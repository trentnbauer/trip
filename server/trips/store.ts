import { randomInt, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { reorderTripDayStops } from './order.ts';
import type { DriveExtra } from './shared-drive.ts';
import type { Location, Place, Stop, StopCategory, Trip, TripDay, TripDayRouteLeg, TripDayStop, TripRevision, TripChecklistItem, TripRevisionSummary, TripSnapshot, TripStatus } from './model.ts';
import type { TripCreateInput } from './validation.ts';

const SCHEMA_VERSION = 28;
/** Versions kept per trip. Each is a full copy of it, roads included. */
const KEPT_REVISIONS = 25;
/** Changes saved closer together than this are one step to undo: many actions take several requests. */
const ONE_STEP_MS = 1000;
const STATUSES = new Set<TripStatus>(['draft', 'planned', 'completed', 'archived']);
const STOP_CATEGORIES = new Set<StopCategory>([
  'attraction', 'scenic_lookout', 'beach', 'photography', 'cafe', 'lunch', 'dinner', 'accommodation', 'fuel', 'rest',
]);
const STOP_ORIGINS = new Set<Stop['origin']>(['manual', 'generated', 'imported']);

type TripRow = {
  id: string; short_id: string; name: string; status: string; start_date: string | null; end_date: string | null;
  start_location: string; end_location: string | null; preferences: string; created_at: string; updated_at: string;
};
type TripDayRow = {
  id: string; trip_id: string; day_number: number; date: string | null;
  start_location: string | null; end_location: string | null; notes: string; start_time: string | null; arrive_time: string | null;
};
type StopRow = {
  id: string; place_id: string | null; name: string; category: string; location: string;
  description: string | null; duration_minutes: number; notes: string | null; origin: string; details: string | null; must_arrive_by: string | null; booking_reference: string | null;
};
type TripDayStopRow = {
  id: string; trip_day_id: string; stop_id: string; visit_order: number;
  planned_arrival: string | null; planned_departure: string | null; visited_at: string | null; locked: number;
};
type RouteLegRow = {
  id: string; trip_day_id: string; leg_order: number; from_stop_id: string | null; to_stop_id: string | null;
  from_location: string; to_location: string; distance_metres: number; duration_seconds: number;
  provider: string; calculated_at: string; geometry: string | null; toll_metres?: number | null;
};
type ChecklistItemRow = {
  id: string; trip_id: string; text: string; item_order: number; completed_at: string | null; created_at: string; updated_at: string;
};
type RevisionRow = {
  id: string; trip_id: string; revision_number: number; created_at: string;
  reason: string | null; snapshot: string;
};

export interface ApplyItineraryStopInput {
  placeId: string;
  place: Place;
  existingStopId?: string;
  durationMinutes: number;
  plannedArrival?: string;
  plannedDeparture?: string;
}
export interface ApplyItineraryRouteLegInput {
  order: number;
  fromPlaceId?: string;
  toPlaceId?: string;
  fromLocation: Location;
  toLocation: Location;
  distanceMetres: number;
  durationSeconds: number;
  provider: string;
  calculatedAt: string;
  geometry?: string;
  tollMetres?: number;
}
export interface ApplyItineraryDayInput {
  dayNumber: number;
  startTime?: string;
  date?: string;
  stops: ApplyItineraryStopInput[];
  routeLegs: ApplyItineraryRouteLegInput[];
}

export interface TripShare { userId: string; access: 'view' | 'edit' }
/** A read-only link, or a co-driver link: one that can also navigate and mark stops visited. */
export type ShareLinkKind = 'share' | 'codriver';
export interface ShareLinkState { /** The link is on. */ link: boolean; /** When it stops working, if it does. */ linkExpiresAt?: string; /** Its token, sealed; absent when it isn't known. Never sent as it is. */ linkSealed?: string; /** It shows exactly where the trip starts and ends. */ linkShowsHome?: boolean; /** It was made for the finished drive, and what it shows of it besides the days. */ linkDrive?: DriveExtra[] }
/** The link fields are the read-only link's. */
export interface TripSharing extends ShareLinkState { ownerId: string | null; shares: TripShare[]; coDriver: ShareLinkState }
export interface TripSummary { days: number; stops: number; visited: number; distanceMetres: number; durationSeconds: number }

/** An AI idea nobody has added or dismissed yet: a stop's fields under its place's id. dayNumber is only the day it is suggested for. */
export type SavedIdea = Pick<Stop, 'name' | 'category' | 'location' | 'description' | 'durationMinutes'> & Required<Pick<Stop, 'details'>> & Pick<Place, 'id' | 'approximate' | 'eateries'> & { dayNumber: number };

/** dayNumber: the day it was on. */
export interface RemovedStop { stop: Stop; dayNumber: number; removedAt: string }

export interface TripStore {
  create(input: TripCreateInput): Trip;
  duplicateTrip(id: string): Trip | undefined;
  get(id: string): Trip | undefined;
  list(): Trip[];
  /** Totals for the trips dashboard, keyed by trip ID. Trips with no days are left out. */
  listTripSummaries(): Record<string, TripSummary>;
  update(trip: Trip): boolean;
  delete(id: string): boolean;
  createDay(tripId: string, input: Omit<TripDay, 'id' | 'tripId'>): TripDay;
  getDay(tripId: string, dayId: string): TripDay | undefined;
  listDays(tripId: string): TripDay[];
  updateDay(day: TripDay): boolean;
  /** Removes the day with its stops; the days after it move up by one. */
  deleteDay(tripId: string, dayId: string): boolean;
  createStop(input: Omit<Stop, 'id'>): Stop;
  getStop(id: string): Stop | undefined;
  updateStop(stop: Stop): boolean;
  deleteStop(id: string): boolean;
  addStopToDay(tripDayId: string, stopId: string, order: number): TripDayStop;
  /** Puts a stop at the end of another day of the same trip, still marked visited if it was. */
  moveStopToDay(tripDayId: string, stopId: string, toDayId: string): TripDayStop | undefined;
  /** visitedAt: when it was marked, if that was earlier, as with no signal. A clock that runs ahead can't put it in the future. */
  setStopVisited(tripDayId: string, stopId: string, visited: boolean, visitedAt?: string): TripDayStop | undefined;
  listDayStops(tripDayId: string): Array<{ association: TripDayStop; stop: Stop }>;
  /** Every stop marked visited, on any trip, latest visit first. */
  listVisitedStops(): ReadonlyArray<{ tripId: string; tripName: string; visitedAt: string; stop: Stop }>;
  reorderDayStops(tripDayId: string, orderedStopIds: readonly string[]): TripDayStop[];
  /** Puts the stops of several days of a trip in a new order, which can move them between those days. All or nothing, with one revision. */
  reorderTripStops(tripId: string, days: ReadonlyArray<{ dayId: string; orderedStopIds: readonly string[] }>): void;
  removeStopFromDay(tripDayId: string, stopId: string): boolean;
  /** snapshot: false when the edit that caused the recalculation already saved a revision. */
  replaceRouteLegs(tripDayId: string, legs: readonly Omit<TripDayRouteLeg, 'id' | 'tripDayId'>[], options?: { snapshot?: boolean }): TripDayRouteLeg[];
  listRouteLegs(tripDayId: string): TripDayRouteLeg[];
  /** With redoDay, only that day is supplied: its hand-made and locked stops stay in order, and its other AI stops are replaced. With
   * reordered, saved stops may change order within their day. */
  applyItinerarySuggestion(tripId: string, expectedRevisionNumber: number, days: readonly ApplyItineraryDayInput[], options?: { redoDay?: number; reordered?: boolean }): TripSnapshot;
  createRevision(tripId: string, reason?: string): TripRevision;
  listRevisions(tripId: string): TripRevisionSummary[];
  getRevision(tripId: string, revisionId: string): TripRevision | undefined;
  restoreRevision(tripId: string, revisionId: string): Trip;
  /**
   * Undoes the trip's last change, or redoes the last one undone. Uses up no version: the one gone back to makes room for the state left.
   * withinSeconds: leaves older changes alone. Undefined when there is nothing to step to.
   */
  stepChange(tripId: string, step: 'undo' | 'redo', withinSeconds?: number): Trip | undefined;
  /** Stops taken off the trip and not on it now, latest first. Kept apart from the versions, so they outlast them. */
  listRemovedStops(tripId: string): RemovedStop[];
  /** Puts a removed stop at the end of the day it was on, or of the last day when there is no such day now. */
  putBackStop(tripId: string, stopId: string): { association: TripDayStop; stop: Stop } | undefined;
  /** AI ideas waiting on the trip's map, oldest first. */
  listIdeas(tripId: string): SavedIdea[];
  /** Saves (or replaces) and removes ideas, by their place's id. The newest 200 are kept. */
  changeIdeas(tripId: string, save: readonly SavedIdea[], remove: readonly string[]): void;
  listChecklistItems(tripId: string): TripChecklistItem[];
  createChecklistItem(tripId: string, text: string): TripChecklistItem;
  updateChecklistItem(tripId: string, itemId: string, input: { text?: string; completed?: boolean }): TripChecklistItem | undefined;
  deleteChecklistItem(tripId: string, itemId: string): boolean;
  reorderChecklistItems(tripId: string, orderedItemIds: readonly string[]): TripChecklistItem[];
  /** Admin settings saved in the app, by environment-variable name. Secret values stay sealed. */
  listAppSettings(): Record<string, string>;
  /** Saves (string) or clears (null) settings in one transaction. */
  saveAppSettings(values: Readonly<Record<string, string | null>>): void;
  listUsers(): AppUser[];
  getUser(id: string): AppUser | undefined;
  /** Who owns each trip (null: made before sharing, open to everyone) and who it is shared with. */
  listTripSharing(): Map<string, TripSharing>;
  setTripOwner(tripId: string, userId: string | null): boolean;
  /** Replaces the trip's share list. */
  setTripShares(tripId: string, shares: readonly TripShare[]): void;
  /** Sets (a hash) or clears (null) the trip's link of a kind, the read-only one unless given. */
  setShareLinkHash(tripId: string, hash: string | null, expiresAt?: string, showHome?: boolean, sealed?: string, kind?: ShareLinkKind, drive?: readonly DriveExtra[]): boolean;
  /** Changes what a link to the finished drive shows. False when there is no such link. */
  setShareLinkDrive(tripId: string, drive: readonly DriveExtra[]): boolean;
  tripIdForShareLink(hash: string, kind?: ShareLinkKind): string | undefined;
  /** Name lookup ignores case. Includes the stored hashes, for sign-in only. */
  getUserSecrets(name: string): (AppUser & { passwordHash?: string; setupHash?: string; setupExpiresAt?: string }) | undefined;
  createUser(input: { name: string; email?: string | null; displayName?: string | null; role: UserRole; passwordHash?: string; setupHash?: string; setupExpiresAt?: string }): AppUser;
  updateUser(id: string, patch: { email?: string | null; displayName?: string | null; role?: UserRole; passwordHash?: string | null; setupHash?: string | null; setupExpiresAt?: string | null }): AppUser | undefined;
  deleteUser(id: string): boolean;
  /** A person's own settings (home, vehicles, planning defaults), by name. */
  getUserPreferences(userId: string): Record<string, unknown>;
  saveUserPreferences(userId: string, values: Readonly<Record<string, unknown>>): void;
  createSession(tokenHash: string, userId: string, expiresAt: string): void;
  getSessionUser(tokenHash: string, now: string): AppUser | undefined;
  deleteSession(tokenHash: string): void;
  deleteUserSessions(userId: string, exceptTokenHash?: string): void;
  /** API keys: only a hash of the key is stored, so a key is shown once. */
  createApiKey(input: { userId: string; name: string; scope: ApiKeyScope; keyHash: string }): ApiKey;
  listApiKeys(userId: string): ApiKey[];
  getApiKeyUser(keyHash: string): { key: ApiKey; user: AppUser } | undefined;
  touchApiKey(id: string, at: string): void;
  deleteApiKey(userId: string, id: string): boolean;
  close(): void;
}

export type UserRole = 'admin' | 'member';
export type ApiKeyScope = 'read' | 'write';
export interface ApiKey { id: string; name: string; scope: ApiKeyScope; createdAt: string; lastUsedAt?: string }
interface ApiKeyRow { id: string; name: string; scope: ApiKeyScope; created_at: string; last_used_at: string | null }
const fromApiKeyRow = (row: ApiKeyRow): ApiKey => ({ id: row.id, name: row.name, scope: row.scope, createdAt: row.created_at, ...(row.last_used_at ? { lastUsedAt: row.last_used_at } : {}) });
export interface AppUser { id: string; name: string; email?: string; displayName?: string; role: UserRole; hasPassword: boolean; setupPending: boolean; createdAt: string; /** When this session signed in; only on a session's user. */ signedInAt?: string }
interface UserRow { id: string; name: string; email: string | null; display_name: string | null; role: UserRole; password_hash: string | null; setup_hash: string | null; setup_expires_at: string | null; created_at: string }
const fromUserRow = (row: UserRow): AppUser => ({ id: row.id, name: row.name, ...(row.email ? { email: row.email } : {}), ...(row.display_name ? { displayName: row.display_name } : {}), role: row.role, hasPassword: !!row.password_hash, setupPending: !!row.setup_hash && !row.password_hash, createdAt: row.created_at });

/** 8 random characters no other trip has, without the ones that look alike (0 and o, 1, i and l). */
function newShortId(db: DatabaseSync): string {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
  for (;;) {
    const id = Array.from({ length: 8 }, () => letters[randomInt(letters.length)]).join('');
    if (!db.prepare('SELECT 1 FROM trips WHERE short_id = ?').get(id)) return id;
  }
}

function migrate(db: DatabaseSync): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  if (row.user_version > SCHEMA_VERSION) {
    throw new Error(`Trip database schema version ${row.user_version} is newer than this app supports.`);
  }
  if (row.user_version < 1) {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE trips (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
        status TEXT NOT NULL CHECK (status IN ('draft', 'planned', 'completed', 'archived')),
        start_date TEXT,
        end_date TEXT,
        start_location TEXT NOT NULL,
        end_location TEXT,
        preferences TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX trips_updated_at_idx ON trips(updated_at DESC);
      PRAGMA user_version = 1;
      COMMIT;
    `);
  }
  if (row.user_version < 2) {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE trip_days (
        id TEXT PRIMARY KEY NOT NULL,
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        day_number INTEGER NOT NULL CHECK (day_number BETWEEN 1 AND 366),
        date TEXT,
        start_location TEXT,
        end_location TEXT,
        notes TEXT NOT NULL DEFAULT '',
        UNIQUE (trip_id, day_number)
      );
      CREATE INDEX trip_days_trip_idx ON trip_days(trip_id, day_number);
      CREATE TABLE stops (
        id TEXT PRIMARY KEY NOT NULL,
        place_id TEXT,
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
        category TEXT NOT NULL CHECK (category IN ('attraction', 'scenic_lookout', 'beach', 'photography', 'cafe', 'lunch', 'dinner', 'accommodation', 'fuel', 'rest')),
        location TEXT NOT NULL,
        description TEXT,
        duration_minutes INTEGER NOT NULL CHECK (duration_minutes BETWEEN 0 AND 1440),
        notes TEXT,
        origin TEXT NOT NULL CHECK (origin IN ('manual', 'generated', 'imported'))
      );
      CREATE INDEX stops_place_idx ON stops(place_id);
      CREATE TABLE trip_day_stops (
        id TEXT PRIMARY KEY NOT NULL,
        trip_day_id TEXT NOT NULL REFERENCES trip_days(id) ON DELETE CASCADE,
        stop_id TEXT NOT NULL REFERENCES stops(id) ON DELETE CASCADE,
        visit_order INTEGER NOT NULL CHECK (visit_order > 0),
        planned_arrival TEXT,
        planned_departure TEXT,
        locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
        UNIQUE (trip_day_id, stop_id),
        UNIQUE (trip_day_id, visit_order)
      );
      CREATE INDEX trip_day_stops_day_idx ON trip_day_stops(trip_day_id, visit_order);
      PRAGMA user_version = 2;
      COMMIT;
    `);
  }
  if (row.user_version < 3) {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE trip_day_route_legs (
        id TEXT PRIMARY KEY NOT NULL,
        trip_day_id TEXT NOT NULL REFERENCES trip_days(id) ON DELETE CASCADE,
        leg_order INTEGER NOT NULL CHECK (leg_order > 0),
        from_stop_id TEXT REFERENCES stops(id) ON DELETE SET NULL,
        to_stop_id TEXT REFERENCES stops(id) ON DELETE SET NULL,
        from_location TEXT NOT NULL,
        to_location TEXT NOT NULL,
        distance_metres REAL NOT NULL CHECK (distance_metres >= 0),
        duration_seconds REAL NOT NULL CHECK (duration_seconds >= 0),
        provider TEXT NOT NULL CHECK (length(provider) > 0),
        calculated_at TEXT NOT NULL,
        geometry TEXT,
        UNIQUE (trip_day_id, leg_order)
      );
      CREATE INDEX trip_day_route_legs_day_idx ON trip_day_route_legs(trip_day_id, leg_order);
      PRAGMA user_version = 3;
      COMMIT;
    `);
  }
  if (row.user_version < 4) {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE trip_revisions (
        id TEXT PRIMARY KEY NOT NULL,
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        revision_number INTEGER NOT NULL CHECK (revision_number > 0),
        created_at TEXT NOT NULL,
        reason TEXT CHECK (reason IS NULL OR length(reason) <= 200),
        snapshot TEXT NOT NULL,
        UNIQUE (trip_id, revision_number)
      );
      CREATE INDEX trip_revisions_trip_idx ON trip_revisions(trip_id, revision_number DESC);
      PRAGMA user_version = 4;
      COMMIT;
    `);
  }
  if (row.user_version < 5) {
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE trip_day_stops ADD COLUMN visited_at TEXT;
      PRAGMA user_version = 5;
      COMMIT;
    `);
  }
  if (row.user_version < 6) {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE trip_checklist_items (
        id TEXT PRIMARY KEY NOT NULL,
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 240),
        item_order INTEGER NOT NULL CHECK (item_order > 0),
        completed_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (trip_id, item_order)
      );
      CREATE INDEX trip_checklist_items_trip_idx ON trip_checklist_items(trip_id, item_order);
      PRAGMA user_version = 6;
      COMMIT;
    `);
  }
  if (row.user_version < 7) {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE app_settings (
        key TEXT PRIMARY KEY NOT NULL CHECK (length(key) BETWEEN 1 AND 100),
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      PRAGMA user_version = 7;
      COMMIT;
    `);
  }
  if (row.user_version < 8) {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE users (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(name) BETWEEN 1 AND 60),
        role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
        password_hash TEXT,
        setup_hash TEXT,
        setup_expires_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE INDEX sessions_user_idx ON sessions(user_id);
      PRAGMA user_version = 8;
      COMMIT;
    `);
  }
  if (row.user_version < 9) {
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE stops ADD COLUMN details TEXT;
      PRAGMA user_version = 9;
      COMMIT;
    `);
  }
  if (row.user_version < 10) {
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE trip_day_route_legs ADD COLUMN toll_metres REAL;
      PRAGMA user_version = 10;
      COMMIT;
    `);
  }
  if (row.user_version < 11) {
    // Trips made before sharing have no owner and stay visible to everyone. A deleted owner's trips are left to admins.
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE trips ADD COLUMN owner_id TEXT;
      CREATE TABLE trip_shares (
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        access TEXT NOT NULL CHECK (access IN ('view', 'edit')),
        PRIMARY KEY (trip_id, user_id)
      );
      PRAGMA user_version = 11;
      COMMIT;
    `);
  }
  if (row.user_version < 12) {
    // Only a hash of a trip's read-only link is kept, so the database and its backups can't be used to open it.
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE trips ADD COLUMN share_link_hash TEXT;
      CREATE UNIQUE INDEX trips_share_link_idx ON trips(share_link_hash) WHERE share_link_hash IS NOT NULL;
      PRAGMA user_version = 12;
      COMMIT;
    `);
  }
  if (row.user_version < 13) {
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE trips ADD COLUMN share_link_expires_at TEXT;
      PRAGMA user_version = 13;
      COMMIT;
    `);
  }
  if (row.user_version < 14) {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE api_keys (
        id TEXT PRIMARY KEY NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
        scope TEXT NOT NULL CHECK (scope IN ('read', 'write')),
        key_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        last_used_at TEXT
      );
      CREATE INDEX api_keys_user_idx ON api_keys(user_id);
      PRAGMA user_version = 14;
      COMMIT;
    `);
  }
  if (row.user_version < 15) {
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE users ADD COLUMN email TEXT CHECK (email IS NULL OR length(email) BETWEEN 3 AND 254);
      ALTER TABLE users ADD COLUMN display_name TEXT CHECK (display_name IS NULL OR length(display_name) BETWEEN 1 AND 60);
      CREATE UNIQUE INDEX users_email_idx ON users(email COLLATE NOCASE) WHERE email IS NOT NULL;
      PRAGMA user_version = 15;
      COMMIT;
    `);
  }
  if (row.user_version < 16) {
    // Read-only links leave out where a trip starts and ends (often home) unless asked; links made before this do too.
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE trips ADD COLUMN share_link_home INTEGER NOT NULL DEFAULT 0;
      PRAGMA user_version = 16;
      COMMIT;
    `);
  }
  if (row.user_version < 17) {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE user_preferences (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        value_json TEXT NOT NULL,
        PRIMARY KEY (user_id, key)
      );
      PRAGMA user_version = 17;
      COMMIT;
    `);
  }
  if (row.user_version < 18) {
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE trip_days ADD COLUMN start_time TEXT;
      PRAGMA user_version = 18;
      COMMIT;
    `);
  }
  if (row.user_version < 19) {
    // The link itself, sealed with APP_SECRET_KEY, so whoever shares the trip can copy it again. Links are still looked up by hash.
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE trips ADD COLUMN share_link_sealed TEXT;
      PRAGMA user_version = 19;
      COMMIT;
    `);
  }
  if (row.user_version < 20) {
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE stops ADD COLUMN must_arrive_by TEXT;
      ALTER TABLE stops ADD COLUMN booking_reference TEXT;
      PRAGMA user_version = 20;
      COMMIT;
    `);
  }
  if (row.user_version < 21) {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE trip_ideas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        place_id TEXT NOT NULL,
        idea_json TEXT NOT NULL,
        UNIQUE (trip_id, place_id)
      );
      PRAGMA user_version = 21;
      COMMIT;
    `);
  }
  if (row.user_version < 22) {
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE trip_days ADD COLUMN arrive_time TEXT;
      PRAGMA user_version = 22;
      COMMIT;
    `);
  }
  if (row.user_version < 23) {
    // The co-driver link, kept as the read-only one is.
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE trips ADD COLUMN codriver_link_hash TEXT;
      ALTER TABLE trips ADD COLUMN codriver_link_expires_at TEXT;
      ALTER TABLE trips ADD COLUMN codriver_link_home INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE trips ADD COLUMN codriver_link_sealed TEXT;
      CREATE UNIQUE INDEX trips_codriver_link_idx ON trips(codriver_link_hash) WHERE codriver_link_hash IS NOT NULL;
      PRAGMA user_version = 23;
      COMMIT;
    `);
  }
  if (row.user_version < 24) {
    // What a link to the finished drive shows, as a JSON list; null for a link made for the plan, which never shows the drive.
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE trips ADD COLUMN share_link_shows TEXT;
      PRAGMA user_version = 24;
      COMMIT;
    `);
  }
  if (row.user_version < 25) {
    // The trip's name in the app's own addresses, /trips/k7m2x9qd. It opens nothing by itself: signing in and access stay the same.
    db.exec('BEGIN IMMEDIATE; ALTER TABLE trips ADD COLUMN short_id TEXT; CREATE UNIQUE INDEX trips_short_id ON trips (short_id);');
    const name = db.prepare('UPDATE trips SET short_id = ? WHERE id = ?');
    for (const { id } of db.prepare('SELECT id FROM trips').all() as { id: string }[]) name.run(newShortId(db), id);
    db.exec('PRAGMA user_version = 25; COMMIT;');
  }
  if (row.user_version < 26) {
    // Saving a stop looks for its trips, and removing one for the drives to and from it: without these, by reading every stop and drive of every trip.
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE INDEX trip_day_stops_stop_idx ON trip_day_stops(stop_id);
      CREATE INDEX trip_day_route_legs_from_idx ON trip_day_route_legs(from_stop_id);
      CREATE INDEX trip_day_route_legs_to_idx ON trip_day_route_legs(to_stop_id);
      PRAGMA user_version = 26;
      COMMIT;
    `);
  }
  if (row.user_version < 27) {
    // Only the newest versions are kept from here on, so the stops that only the others still have go on the list of removed stops first.
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE trip_removed_stops (
        trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        stop_id TEXT NOT NULL,
        day_number INTEGER NOT NULL,
        removed_at TEXT NOT NULL,
        stop_json TEXT NOT NULL,
        PRIMARY KEY (trip_id, stop_id)
      );
    `);
    const onTrip = db.prepare('SELECT 1 FROM trip_day_stops a JOIN trip_days d ON d.id = a.trip_day_id WHERE a.stop_id = ? AND d.trip_id = ?');
    const note = db.prepare('INSERT INTO trip_removed_stops (trip_id, stop_id, day_number, removed_at, stop_json) VALUES (?, ?, ?, ?, ?)');
    // Newest first, so a stop is noted as it last was. One version at a time: together they can be gigabytes, and SQLite's own JSON functions take minutes.
    const seen = new Set<string>();
    for (const version of db.prepare('SELECT trip_id, created_at, snapshot FROM trip_revisions ORDER BY trip_id, revision_number DESC').iterate() as Iterable<Pick<RevisionRow, 'trip_id' | 'created_at' | 'snapshot'>>) {
      for (const { day, stops } of (JSON.parse(version.snapshot) as TripSnapshot).days) for (const { stop } of stops) {
        const key = version.trip_id + ' ' + stop.id;
        if (seen.has(key)) continue;
        seen.add(key);
        if (!onTrip.get(stop.id, version.trip_id)) note.run(version.trip_id, stop.id, day.dayNumber, version.created_at, JSON.stringify(stop));
      }
    }
    db.exec(`
      DELETE FROM trip_revisions AS r
        WHERE revision_number <= (SELECT MAX(revision_number) FROM trip_revisions WHERE trip_id = r.trip_id) - ${KEPT_REVISIONS};
      PRAGMA user_version = 27;
      COMMIT;
    `);
  }
  if (row.user_version < 28) {
    // step: 1 for the trip as it was before a change, which undo goes back to; 2 for one that was undone, which redo goes back to; 0 for the rest.
    db.exec('BEGIN IMMEDIATE; ALTER TABLE trip_revisions ADD COLUMN step INTEGER NOT NULL DEFAULT 0; PRAGMA user_version = 28; COMMIT;');
  }
}
/** How far a leg runs on toll roads, when the router said; anything else is stored as unknown. */
const tollMetresOrNull = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

function fromChecklistItemRow(row: ChecklistItemRow): TripChecklistItem {
  return {
    id: row.id, tripId: row.trip_id, text: row.text, order: row.item_order,
    ...(row.completed_at ? { completedAt: row.completed_at } : {}),
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function fromTripRow(row: TripRow): Trip {
  if (!STATUSES.has(row.status as TripStatus)) throw new Error('Trip database contains an unsupported status.');
  return {
    id: row.id, shortId: row.short_id, name: row.name, status: row.status as TripStatus,
    ...(row.start_date ? { startDate: row.start_date } : {}),
    ...(row.end_date ? { endDate: row.end_date } : {}),
    startLocation: JSON.parse(row.start_location),
    ...(row.end_location ? { endLocation: JSON.parse(row.end_location) } : {}),
    preferences: JSON.parse(row.preferences),
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function fromDayRow(row: TripDayRow, startTime?: string): TripDay {
  return {
    id: row.id, tripId: row.trip_id, dayNumber: row.day_number,
    ...(row.date ? { date: row.date } : {}),
    ...(startTime ? { startTime } : {}),
    ...(row.arrive_time ? { arriveTime: row.arrive_time } : {}),
    ...(row.start_location ? { startLocation: JSON.parse(row.start_location) } : {}),
    ...(row.end_location ? { endLocation: JSON.parse(row.end_location) } : {}),
    notes: row.notes,
  };
}

function fromStopRow(row: StopRow): Stop {
  if (!STOP_CATEGORIES.has(row.category as StopCategory) || !STOP_ORIGINS.has(row.origin as Stop['origin'])) {
    throw new Error('Trip database contains an unsupported stop category or origin.');
  }
  return {
    id: row.id, ...(row.place_id ? { placeId: row.place_id } : {}),
    name: row.name, category: row.category as StopCategory, location: JSON.parse(row.location),
    ...(row.description ? { description: row.description } : {}),
    durationMinutes: row.duration_minutes,
    ...(row.notes ? { notes: row.notes } : {}),
    ...(row.details ? { details: JSON.parse(row.details) } : {}),
    ...(row.must_arrive_by ? { mustArriveBy: row.must_arrive_by } : {}),
    ...(row.booking_reference ? { bookingReference: row.booking_reference } : {}),
    origin: row.origin as Stop['origin'],
  };
}

function fromAssociationRow(row: TripDayStopRow): TripDayStop {
  return {
    id: row.id, tripDayId: row.trip_day_id, stopId: row.stop_id, order: row.visit_order,
    ...(row.planned_arrival ? { plannedArrival: row.planned_arrival } : {}),
    ...(row.planned_departure ? { plannedDeparture: row.planned_departure } : {}),
    ...(row.visited_at ? { visitedAt: row.visited_at } : {}),
    locked: row.locked === 1,
  };
}

function fromRouteLegRow(row: RouteLegRow): TripDayRouteLeg {
  return {
    id: row.id, tripDayId: row.trip_day_id, order: row.leg_order,
    ...(row.from_stop_id ? { fromStopId: row.from_stop_id } : {}),
    ...(row.to_stop_id ? { toStopId: row.to_stop_id } : {}),
    fromLocation: JSON.parse(row.from_location),
    toLocation: JSON.parse(row.to_location),
    distanceMetres: row.distance_metres,
    durationSeconds: row.duration_seconds,
    provider: row.provider,
    calculatedAt: row.calculated_at,
    ...(row.geometry ? { geometry: row.geometry } : {}),
    ...(row.toll_metres != null ? { tollMetres: row.toll_metres } : {}),
  };
}

function validLocation(location: Location): boolean {
  return typeof location.label === 'string' && location.label.trim().length > 0
    && Number.isFinite(location.latitude) && location.latitude >= -90 && location.latitude <= 90
    && Number.isFinite(location.longitude) && location.longitude >= -180 && location.longitude <= 180;
}

/** Opens the app's SQLite database and applies any pending schema migrations. */
export function openTripStore(databasePath = join(process.env.DATA_DIR || resolve('data'), 'trips.sqlite')): TripStore {
  mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(databasePath);
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    migrate(db);
  } catch (error) {
    db.close();
    throw error;
  }

  const insertTrip = db.prepare(`
    INSERT INTO trips (id, name, status, start_date, end_date, start_location, end_location, preferences, created_at, updated_at, short_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const selectTrip = db.prepare('SELECT * FROM trips WHERE id = ?');
  const selectTrips = db.prepare('SELECT * FROM trips ORDER BY updated_at DESC, id ASC');
  const updateTrip = db.prepare(`
    UPDATE trips SET name = ?, status = ?, start_date = ?, end_date = ?, start_location = ?,
      end_location = ?, preferences = ?, updated_at = ? WHERE id = ?
  `);
  const deleteTrip = db.prepare('DELETE FROM trips WHERE id = ?');
  const deleteLooseStops = db.prepare('DELETE FROM stops WHERE id NOT IN (SELECT stop_id FROM trip_day_stops)');

  const insertDay = db.prepare('INSERT INTO trip_days (id, trip_id, day_number, date, start_location, end_location, notes, start_time, arrive_time) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  // A day without a date of its own takes it from the trip's start date, so it follows when the trip moves.
  const tripDate = "date(t.start_date, (d.day_number - 1) || ' days')";
  const dayColumns = `d.id, d.trip_id, d.day_number, COALESCE(d.date, ${tripDate}) AS date, d.start_location, d.end_location, d.notes, d.start_time, d.arrive_time
    FROM trip_days d JOIN trips t ON t.id = d.trip_id`;
  const selectDay = db.prepare(`SELECT ${dayColumns} WHERE d.trip_id = ? AND d.id = ?`);
  const selectOwnDate = db.prepare('SELECT date FROM trip_days WHERE id = ?');
  const selectDayById = db.prepare('SELECT id FROM trip_days WHERE id = ?');
  const selectDays = db.prepare(`SELECT ${dayColumns} WHERE d.trip_id = ? ORDER BY d.day_number ASC, d.id ASC`);
  // Forgets saved dates that only repeat the trip's own, before the trip or the day moves.
  const followTripDates = db.prepare(`UPDATE trip_days AS d SET date = NULL
    WHERE d.trip_id = ? AND d.date = (SELECT ${tripDate} FROM trips t WHERE t.id = d.trip_id)`);
  const updateDay = db.prepare('UPDATE trip_days SET day_number = ?, date = ?, start_location = ?, end_location = ?, notes = ?, start_time = ?, arrive_time = ? WHERE trip_id = ? AND id = ?');
  const selectDayStart = db.prepare('SELECT id, start_time, arrive_time FROM trip_days WHERE id = ?');
  const selectStopDays = db.prepare('SELECT d.id, d.start_time, d.arrive_time FROM trip_days d JOIN trip_day_stops a ON a.trip_day_id = d.id WHERE a.stop_id = ?');
  const setDayStart = db.prepare('UPDATE trip_days SET start_time = ? WHERE id = ?');
  const deleteDay = db.prepare('DELETE FROM trip_days WHERE trip_id = ? AND id = ?');
  const setDayNumber = db.prepare('UPDATE trip_days SET day_number = ? WHERE id = ?');
  const deleteStopsForTrip = db.prepare('DELETE FROM trip_day_stops WHERE trip_day_id IN (SELECT id FROM trip_days WHERE trip_id = ?)');
  const deleteLegsForTrip = db.prepare('DELETE FROM trip_day_route_legs WHERE trip_day_id IN (SELECT id FROM trip_days WHERE trip_id = ?)');

  const insertStop = db.prepare('INSERT INTO stops (id, place_id, name, category, location, description, duration_minutes, notes, origin, details, must_arrive_by, booking_reference) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const selectStop = db.prepare('SELECT * FROM stops WHERE id = ?');
  const setStopDuration = db.prepare('UPDATE stops SET duration_minutes = ? WHERE id = ?');
  const updateStop = db.prepare('UPDATE stops SET place_id = ?, name = ?, category = ?, location = ?, description = ?, duration_minutes = ?, notes = ?, origin = ?, details = ?, must_arrive_by = ?, booking_reference = ? WHERE id = ?');
  const deleteStop = db.prepare('DELETE FROM stops WHERE id = ?');

  const insertAssociation = db.prepare('INSERT INTO trip_day_stops (id, trip_day_id, stop_id, visit_order, locked) VALUES (?, ?, ?, ?, 0)');
  const insertAssociationSnapshot = db.prepare('INSERT INTO trip_day_stops (id, trip_day_id, stop_id, visit_order, planned_arrival, planned_departure, visited_at, locked) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const updateAssociationSchedule = db.prepare('UPDATE trip_day_stops SET visit_order = ?, planned_arrival = ?, planned_departure = ? WHERE trip_day_id = ? AND stop_id = ?');
  // Planned times belong to the day the stop leaves.
  const moveAssociation = db.prepare('UPDATE trip_day_stops SET trip_day_id = ?, visit_order = ?, planned_arrival = NULL, planned_departure = NULL WHERE trip_day_id = ? AND stop_id = ?');
  const updateAssociationVisited = db.prepare('UPDATE trip_day_stops SET visited_at = ? WHERE trip_day_id = ? AND stop_id = ?');
  const selectAssociations = db.prepare('SELECT * FROM trip_day_stops WHERE trip_day_id = ? ORDER BY visit_order ASC, id ASC');
  const deleteAssociation = db.prepare('DELETE FROM trip_day_stops WHERE trip_day_id = ? AND stop_id = ?');
  const offsetOrders = db.prepare('UPDATE trip_day_stops SET visit_order = visit_order + ? WHERE trip_day_id = ?');
  const setOrder = db.prepare('UPDATE trip_day_stops SET visit_order = ? WHERE trip_day_id = ? AND id = ?');
  const deleteRouteLegs = db.prepare('DELETE FROM trip_day_route_legs WHERE trip_day_id = ?');
  const insertRouteLeg = db.prepare(`INSERT INTO trip_day_route_legs
    (id, trip_day_id, leg_order, from_stop_id, to_stop_id, from_location, to_location,
     distance_metres, duration_seconds, provider, calculated_at, geometry, toll_metres)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const selectRouteLegs = db.prepare('SELECT * FROM trip_day_route_legs WHERE trip_day_id = ? ORDER BY leg_order ASC');
  const insertRevision = db.prepare('INSERT INTO trip_revisions (id, trip_id, revision_number, created_at, reason, snapshot, step) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const pruneRevisions = db.prepare('DELETE FROM trip_revisions WHERE trip_id = ?1 AND id NOT IN (SELECT id FROM trip_revisions WHERE trip_id = ?1 ORDER BY revision_number DESC LIMIT ?2)');
  const deleteRedo = db.prepare('DELETE FROM trip_revisions WHERE trip_id = ? AND step = 2');
  const deleteRevision = db.prepare('DELETE FROM trip_revisions WHERE id = ?');
  const swapRevision = db.prepare('UPDATE trip_revisions SET snapshot = ?, step = ? WHERE id = ?');
  const insertRemoved = db.prepare('INSERT OR REPLACE INTO trip_removed_stops (trip_id, stop_id, day_number, removed_at, stop_json) VALUES (?, ?, ?, ?, ?)');
  const trimRemoved = db.prepare('DELETE FROM trip_removed_stops WHERE trip_id = ?1 AND rowid NOT IN (SELECT rowid FROM trip_removed_stops WHERE trip_id = ?1 ORDER BY removed_at DESC, rowid DESC LIMIT 200)');
  const selectRemoved = db.prepare(`SELECT day_number, removed_at, stop_json FROM trip_removed_stops r WHERE trip_id = ?
    AND NOT EXISTS (SELECT 1 FROM trip_day_stops a JOIN trip_days d ON d.id = a.trip_day_id WHERE a.stop_id = r.stop_id AND d.trip_id = r.trip_id)
    ORDER BY removed_at DESC, rowid DESC`);
  const selectRevision = db.prepare('SELECT * FROM trip_revisions WHERE trip_id = ? AND id = ?');
  const selectRevisions = db.prepare('SELECT id, trip_id, revision_number, created_at, reason FROM trip_revisions WHERE trip_id = ? AND step < 2 ORDER BY revision_number DESC');
  const selectSteps = db.prepare('SELECT id, created_at FROM trip_revisions WHERE trip_id = ? AND step = ? ORDER BY revision_number DESC');
  const selectMaxRevision = db.prepare('SELECT MAX(revision_number) AS max_revision FROM trip_revisions WHERE trip_id = ?');
  const insertChecklistItem = db.prepare('INSERT INTO trip_checklist_items (id, trip_id, text, item_order, completed_at, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?)');
  const selectIdeas = db.prepare('SELECT idea_json FROM trip_ideas WHERE trip_id = ? ORDER BY id');
  const saveIdea = db.prepare('INSERT INTO trip_ideas (trip_id, place_id, idea_json) VALUES (?, ?, ?) ON CONFLICT (trip_id, place_id) DO UPDATE SET idea_json = excluded.idea_json');
  const deleteIdea = db.prepare('DELETE FROM trip_ideas WHERE trip_id = ? AND place_id = ?');
  const trimIdeas = db.prepare('DELETE FROM trip_ideas WHERE trip_id = ?1 AND id NOT IN (SELECT id FROM trip_ideas WHERE trip_id = ?1 ORDER BY id DESC LIMIT 200)');
  const selectChecklistItems = db.prepare('SELECT * FROM trip_checklist_items WHERE trip_id = ? ORDER BY item_order ASC, created_at ASC, id ASC');
  const selectChecklistItem = db.prepare('SELECT * FROM trip_checklist_items WHERE trip_id = ? AND id = ?');
  const selectMaxChecklistOrder = db.prepare('SELECT MAX(item_order) AS max_order FROM trip_checklist_items WHERE trip_id = ?');
  const updateChecklistItem = db.prepare('UPDATE trip_checklist_items SET text = ?, completed_at = ?, updated_at = ? WHERE trip_id = ? AND id = ?');
  const deleteChecklistItem = db.prepare('DELETE FROM trip_checklist_items WHERE trip_id = ? AND id = ?');
  const offsetChecklistOrders = db.prepare('UPDATE trip_checklist_items SET item_order = item_order + ? WHERE trip_id = ?');
  const setChecklistOrder = db.prepare('UPDATE trip_checklist_items SET item_order = ? WHERE trip_id = ? AND id = ?');
  const selectTripIdForDay = db.prepare('SELECT trip_id FROM trip_days WHERE id = ?');
  const selectTripIdsForStop = db.prepare('SELECT DISTINCT d.trip_id FROM trip_day_stops a JOIN trip_days d ON d.id = a.trip_day_id WHERE a.stop_id = ?');
  const selectTripIdForAssociation = db.prepare('SELECT d.trip_id, d.day_number FROM trip_day_stops a JOIN trip_days d ON d.id = a.trip_day_id WHERE a.trip_day_id = ? AND a.stop_id = ?');

  const selectVisits = db.prepare(`SELECT s.*, t.id AS trip_id, t.name AS trip_name, a.visited_at
        FROM trip_day_stops a JOIN stops s ON s.id = a.stop_id JOIN trip_days d ON d.id = a.trip_day_id JOIN trips t ON t.id = d.trip_id
        WHERE a.visited_at IS NOT NULL ORDER BY a.visited_at DESC`);
  // Every day of a trip asks for all visits as it opens, so they are kept until something is saved, here or on another connection.
  const dataVersion = db.prepare('PRAGMA data_version'), totalChanges = db.prepare('SELECT total_changes() AS n');
  let visits: { at: string; list: ReturnType<TripStore['listVisitedStops']> } | undefined;
  const selectAppSettings = db.prepare('SELECT key, value FROM app_settings ORDER BY key');

  const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  const clock = (at: number) => at < 1440 ? String(Math.floor(at / 60)).padStart(2, '0') + ':' + String(at % 60).padStart(2, '0') : null;
  /** When a day sets off. With an arrival time, that is early enough for its drives and visits, though never before midnight (as dayStartMin in web/app.js). */
  const startOf = (row: Pick<TripDayRow, 'id' | 'start_time' | 'arrive_time'>): string | undefined => {
    if (!row.arrive_time) return row.start_time ?? undefined;
    const legs = selectRouteLegs.all(row.id) as RouteLegRow[], drive = (stopId: string | null) => Math.ceil((legs.find(leg => leg.to_stop_id === stopId)?.duration_seconds ?? 0) / 60);
    let at = 0, reached = 0;
    for (const { stop_id } of selectAssociations.all(row.id) as TripDayStopRow[]) {
      reached = at + drive(stop_id);
      at = reached + (selectStop.get(stop_id) as StopRow).duration_minutes;
    }
    if (legs.some(leg => !leg.to_stop_id)) reached = at + drive(null);
    return clock(Math.max(0, minutesOf(row.arrive_time) - reached))!;
  };
  const readDay = (row: TripDayRow): TripDay => fromDayRow(row, startOf(row));
  /** The two times as they are saved: an arrival time takes the place of the start worked out from it. */
  const dayTimes = (day: Pick<TripDay, 'startTime' | 'arriveTime'>) => [day.arriveTime ? null : day.startTime ?? null, day.arriveTime ?? null] as const;

  /** Works out again the planned times a day's stops were given, so calendar and map exports follow its start time and order. */
  const replan = (dayId: string, startTime?: string): void => {
    const legs = selectRouteLegs.all(dayId) as RouteLegRow[];
    let at = startTime ? minutesOf(startTime) : Infinity;
    for (const row of selectAssociations.all(dayId) as TripDayStopRow[]) {
      at += Math.ceil((legs.find(leg => leg.to_stop_id === row.stop_id)?.duration_seconds ?? 0) / 60);
      const arrive = clock(at);
      at += (selectStop.get(row.stop_id) as StopRow).duration_minutes;
      const leave = arrive && clock(at);
      if (row.planned_arrival) updateAssociationSchedule.run(row.visit_order, leave && arrive, leave, dayId, row.stop_id);
    }
  };

  /** Whether a saved leg still belongs to its day. A stop that leaves a day keeps its old legs there until the route is worked out again. */
  const legFits = (leg: Pick<TripDayRouteLeg, 'fromStopId' | 'toStopId'>, stopIds: ReadonlySet<string>): boolean =>
    leg.fromStopId || leg.toStopId ? [leg.fromStopId, leg.toStopId].every(id => !id || stopIds.has(id)) : !stopIds.size;

  const buildSnapshot = (tripId: string): TripSnapshot => {
    const tripRow = selectTrip.get(tripId) as TripRow | undefined;
    if (!tripRow) throw new RangeError('Trip does not exist.');
    const trip = fromTripRow(tripRow);
    const days = (selectDays.all(tripId) as TripDayRow[]).map(dayRow => {
      const stops = (selectAssociations.all(dayRow.id) as TripDayStopRow[]).map(associationRow => {
        const stopRow = selectStop.get(associationRow.stop_id) as StopRow | undefined;
        if (!stopRow) throw new Error('Trip-day stop references a missing stop.');
        return { association: fromAssociationRow(associationRow), stop: fromStopRow(stopRow) };
      });
      const stopIds = new Set(stops.map(entry => entry.stop.id));
      const routeLegs = (selectRouteLegs.all(dayRow.id) as RouteLegRow[]).map(fromRouteLegRow).filter(leg => legFits(leg, stopIds));
      return { day: readDay(dayRow), stops, routeLegs };
    });
    return { trip, days };
  };

  /** Saves a version and lets go of the ones over the limit. Runs inside the caller's transaction. */
  const saveRevision = (id: string, tripId: string, number: number, createdAt: string, reason: string | null, snapshot: TripSnapshot, step: 0 | 1): void => {
    // A new change leaves nothing to redo.
    if (step) deleteRedo.run(tripId);
    insertRevision.run(id, tripId, number, createdAt, reason, JSON.stringify(snapshot), step);
    pruneRevisions.run(tripId, KEPT_REVISIONS);
  };
  /** Notes a stop that is about to leave the trip. The list leaves out any that are on it, so one that turns out to stay does no harm. */
  const noteRemoved = (tripId: string, dayNumber: number, stop: Stop): void => {
    insertRemoved.run(tripId, stop.id, dayNumber, new Date().toISOString(), JSON.stringify(stop));
    trimRemoved.run(tripId);
  };

  const createRevisionSnapshot = (tripId: string, reason?: string, step: 0 | 1 = 1): TripRevision => {
    const cleanReason = reason?.trim();
    if (reason !== undefined && (!cleanReason || cleanReason.length > 200)) {
      throw new TypeError('Revision reason must be between 1 and 200 characters when supplied.');
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const snapshot = buildSnapshot(tripId);
      const maximum = selectMaxRevision.get(tripId) as { max_revision: number | null };
      const revisionNumber = (maximum.max_revision ?? 0) + 1;
      const createdAt = new Date().toISOString();
      const id = randomUUID();
      saveRevision(id, tripId, revisionNumber, createdAt, cleanReason ?? null, snapshot, step);
      db.exec('COMMIT');
      return { id, tripId, revisionNumber, createdAt, ...(cleanReason ? { reason: cleanReason } : {}), snapshot };
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };

  /** Puts the plan back to a version. Visited marks are not part of the plan: a stop on the trip keeps the one it has now. Runs inside the caller's transaction. */
  const applySnapshot = (tripId: string, target: TripSnapshot, currentSnapshot: TripSnapshot): Trip => {
    const visitedNow = new Map(currentSnapshot.days.flatMap(item => item.stops.map(entry => [entry.stop.id, entry.association.visitedAt] as const)));
    const now = new Date().toISOString();
    const restoredTrip = target.trip;
    const updateResult = updateTrip.run(
      // The plan goes back, not whether the trip has been driven: that is kept with its lifecycle, not in the version.
      restoredTrip.name, currentSnapshot.trip.status, restoredTrip.startDate ?? null, restoredTrip.endDate ?? null,
      JSON.stringify(restoredTrip.startLocation), restoredTrip.endLocation ? JSON.stringify(restoredTrip.endLocation) : null,
      JSON.stringify(restoredTrip.preferences), now, tripId,
    );
    if (Number(updateResult.changes) === 0) throw new RangeError('Trip does not exist.');

    // Days in both versions are changed in place: deleting one would take its notes, photos and costs off that day.
    deleteStopsForTrip.run(tripId);
    deleteLegsForTrip.run(tripId);
    const targetNumbers = new Map(target.days.map(item => [item.day.id, item.day.dayNumber]));
    const kept = new Set<string>();
    for (const { day } of currentSnapshot.days) {
      if (targetNumbers.has(day.id)) kept.add(day.id); else deleteDay.run(tripId, day.id);
    }
    // Day numbers are unique and at most 366, so renumbered days wait on unused numbers first.
    const used = new Set([...targetNumbers.values(), ...currentSnapshot.days.map(item => item.day.dayNumber)]);
    let spare = 366;
    for (const { day } of currentSnapshot.days) {
      if (!kept.has(day.id) || targetNumbers.get(day.id) === day.dayNumber) continue;
      while (used.has(spare)) spare--;
      setDayNumber.run(spare--, day.id);
    }
    const stops = new Map<string, Stop>();
    for (const item of target.days) {
      for (const entry of item.stops) stops.set(entry.stop.id, entry.stop);
    }
    for (const { day, stops: current } of currentSnapshot.days) for (const { stop } of current) if (!stops.has(stop.id)) noteRemoved(tripId, day.dayNumber, stop);
    for (const stop of stops.values()) {
      const existing = selectStop.get(stop.id) as StopRow | undefined;
      if (existing) {
        updateStop.run(stop.placeId ?? null, stop.name, stop.category, JSON.stringify(stop.location),
          stop.description ?? null, stop.durationMinutes, stop.notes ?? null, stop.origin, stop.details ? JSON.stringify(stop.details) : null, stop.mustArriveBy ?? null, stop.bookingReference ?? null, stop.id);
      } else {
        insertStop.run(stop.id, stop.placeId ?? null, stop.name, stop.category, JSON.stringify(stop.location),
          stop.description ?? null, stop.durationMinutes, stop.notes ?? null, stop.origin, stop.details ? JSON.stringify(stop.details) : null, stop.mustArriveBy ?? null, stop.bookingReference ?? null);
      }
    }

    for (const item of target.days) {
      const day = item.day;
      const values = [day.dayNumber, day.date ?? null,
        day.startLocation ? JSON.stringify(day.startLocation) : null,
        day.endLocation ? JSON.stringify(day.endLocation) : null, day.notes, ...dayTimes(day)] as const;
      if (kept.has(day.id)) updateDay.run(...values, tripId, day.id); else insertDay.run(day.id, tripId, ...values);
      const dayStopIds = new Set(item.stops.map(entry => entry.stop.id));
      for (const entry of item.stops) {
        const association = entry.association;
        if (association.tripDayId !== day.id || association.stopId !== entry.stop.id) {
          throw new TypeError('Trip revision contains an invalid stop association.');
        }
        insertAssociationSnapshot.run(
          association.id, day.id, entry.stop.id, association.order,
          association.plannedArrival ?? null, association.plannedDeparture ?? null, (visitedNow.has(entry.stop.id) ? visitedNow.get(entry.stop.id) : association.visitedAt) ?? null, association.locked ? 1 : 0,
        );
      }
      for (const leg of item.routeLegs) {
        if (leg.tripDayId !== day.id) throw new TypeError('Trip revision contains a route leg of another day.');
        if (!legFits(leg, dayStopIds)) continue; // versions saved before these were left out
        insertRouteLeg.run(
          leg.id, day.id, leg.order, leg.fromStopId ?? null, leg.toStopId ?? null,
          JSON.stringify(leg.fromLocation), JSON.stringify(leg.toLocation),
          leg.distanceMetres, leg.durationSeconds, leg.provider, leg.calculatedAt, leg.geometry ?? null, tollMetresOrNull(leg.tollMetres),
        );
      }
    }
    return { ...restoredTrip, shortId: currentSnapshot.trip.shortId, status: currentSnapshot.trip.status, updatedAt: now };
  };

  return {
    create(input) {
      const now = new Date().toISOString();
      const trip: Trip = {
        id: randomUUID(), shortId: newShortId(db), name: input.name, status: 'draft',
        ...(input.startDate ? { startDate: input.startDate } : {}),
        ...(input.endDate ? { endDate: input.endDate } : {}),
        startLocation: structuredClone(input.startLocation),
        ...(input.endLocation ? { endLocation: structuredClone(input.endLocation) } : {}),
        preferences: structuredClone(input.preferences), createdAt: now, updatedAt: now,
      };
      insertTrip.run(
        trip.id, trip.name, trip.status, trip.startDate ?? null, trip.endDate ?? null,
        JSON.stringify(trip.startLocation), trip.endLocation ? JSON.stringify(trip.endLocation) : null,
        JSON.stringify(trip.preferences), trip.createdAt, trip.updatedAt, trip.shortId,
      );
      return trip;
    },
    duplicateTrip(id) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const source = buildSnapshot(id);
        const now = new Date().toISOString();
        const trip: Trip = {
          ...source.trip,
          id: randomUUID(), shortId: newShortId(db),
          name: ('Copy of ' + source.trip.name).slice(0, 120),
          status: 'draft',
          createdAt: now,
          updatedAt: now,
        };
        const stopIds = new Map<string, string>();
        insertTrip.run(
          trip.id, trip.name, trip.status, trip.startDate ?? null, trip.endDate ?? null,
          JSON.stringify(trip.startLocation), trip.endLocation ? JSON.stringify(trip.endLocation) : null,
          JSON.stringify(trip.preferences), trip.createdAt, trip.updatedAt, trip.shortId,
        );
        for (const item of source.days) {
          const dayId = randomUUID();
          insertDay.run(
            dayId, trip.id, item.day.dayNumber, item.day.date ?? null,
            item.day.startLocation ? JSON.stringify(item.day.startLocation) : null,
            item.day.endLocation ? JSON.stringify(item.day.endLocation) : null,
            item.day.notes, ...dayTimes(item.day),
          );
          for (const entry of item.stops) {
            let stopId = stopIds.get(entry.stop.id);
            if (!stopId) {
              stopId = randomUUID();
              stopIds.set(entry.stop.id, stopId);
              insertStop.run(
                stopId, entry.stop.placeId ?? null, entry.stop.name, entry.stop.category,
                JSON.stringify(entry.stop.location), entry.stop.description ?? null,
                entry.stop.durationMinutes, entry.stop.notes ?? null, entry.stop.origin,
                entry.stop.details ? JSON.stringify(entry.stop.details) : null,
                // The booking was made for the trip being copied; the time to be there still shapes the day.
                entry.stop.mustArriveBy ?? null, null,
              );
            }
            insertAssociationSnapshot.run(
              randomUUID(), dayId, stopId, entry.association.order,
              entry.association.plannedArrival ?? null, entry.association.plannedDeparture ?? null,
              null, entry.association.locked ? 1 : 0,
            );
          }
          for (const leg of item.routeLegs) {
            const fromStopId = leg.fromStopId ? stopIds.get(leg.fromStopId) : undefined;
            const toStopId = leg.toStopId ? stopIds.get(leg.toStopId) : undefined;
            if ((leg.fromStopId && !fromStopId) || (leg.toStopId && !toStopId)) {
              throw new RangeError('A source route leg references a stop that is not part of its trip.');
            }
            insertRouteLeg.run(
              randomUUID(), dayId, leg.order, fromStopId ?? null, toStopId ?? null,
              JSON.stringify(leg.fromLocation), JSON.stringify(leg.toLocation),
              leg.distanceMetres, leg.durationSeconds, leg.provider, leg.calculatedAt, leg.geometry ?? null, tollMetresOrNull(leg.tollMetres),
            );
          }
        }
        const snapshot = buildSnapshot(trip.id);
        insertRevision.run(randomUUID(), trip.id, 1, now, 'Trip duplicated', JSON.stringify(snapshot), 0);
        db.exec('COMMIT');
        return trip;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    get(id) {
      const row = selectTrip.get(id) as TripRow | undefined;
      return row ? fromTripRow(row) : undefined;
    },
    list() {
      return (selectTrips.all() as TripRow[]).map(fromTripRow);
    },
    listTripSummaries() {
      const rows = db.prepare(`
        SELECT d.trip_id AS tripId, COUNT(DISTINCT d.id) AS days,
          (SELECT COUNT(*) FROM trip_day_stops s JOIN trip_days d2 ON d2.id = s.trip_day_id WHERE d2.trip_id = d.trip_id) AS stops,
          (SELECT COUNT(*) FROM trip_day_stops s JOIN trip_days d2 ON d2.id = s.trip_day_id WHERE d2.trip_id = d.trip_id AND s.visited_at IS NOT NULL) AS visited,
          (SELECT COALESCE(SUM(l.distance_metres), 0) FROM trip_day_route_legs l JOIN trip_days d2 ON d2.id = l.trip_day_id WHERE d2.trip_id = d.trip_id) AS distanceMetres,
          (SELECT COALESCE(SUM(l.duration_seconds), 0) FROM trip_day_route_legs l JOIN trip_days d2 ON d2.id = l.trip_day_id WHERE d2.trip_id = d.trip_id) AS durationSeconds
        FROM trip_days d GROUP BY d.trip_id`).all() as unknown as Array<TripSummary & { tripId: string }>;
      return Object.fromEntries(rows.map(({ tripId, ...summary }) => [tripId, { ...summary }]));
    },
    update(trip) {
      const current = selectTrip.get(trip.id) as TripRow | undefined;
      // Starting, finishing or reopening a trip is not a change to its plan.
      if (current) createRevisionSnapshot(trip.id, 'Before trip update', current.status === trip.status ? 1 : 0);
      followTripDates.run(trip.id);
      const result = updateTrip.run(
        trip.name, trip.status, trip.startDate ?? null, trip.endDate ?? null,
        JSON.stringify(trip.startLocation), trip.endLocation ? JSON.stringify(trip.endLocation) : null,
        JSON.stringify(trip.preferences), new Date().toISOString(), trip.id,
      );
      return Number(result.changes) > 0;
    },
    delete(id) {
      const deleted = Number(deleteTrip.run(id).changes) > 0;
      // Its places and notes go too. A stop only an earlier version of another trip has is safe: the version holds its own copy.
      if (deleted) deleteLooseStops.run();
      return deleted;
    },
    createDay(tripId, input) {
      if (selectTrip.get(tripId)) createRevisionSnapshot(tripId, 'Before trip day creation');
      const day: TripDay = {
        id: randomUUID(), tripId, dayNumber: input.dayNumber,
        ...(input.date ? { date: input.date } : {}),
        ...(input.startLocation ? { startLocation: structuredClone(input.startLocation) } : {}),
        ...(input.endLocation ? { endLocation: structuredClone(input.endLocation) } : {}),
        notes: input.notes,
        ...(input.startTime ? { startTime: input.startTime } : {}),
        ...(input.arriveTime ? { arriveTime: input.arriveTime } : {}),
      };
      insertDay.run(day.id, day.tripId, day.dayNumber, day.date ?? null,
        day.startLocation ? JSON.stringify(day.startLocation) : null,
        day.endLocation ? JSON.stringify(day.endLocation) : null, day.notes, ...dayTimes(day));
      return readDay(selectDay.get(tripId, day.id) as TripDayRow);
    },
    getDay(tripId, dayId) {
      const row = selectDay.get(tripId, dayId) as TripDayRow | undefined;
      return row ? readDay(row) : undefined;
    },
    listDays(tripId) {
      return (selectDays.all(tripId) as TripDayRow[]).map(readDay);
    },
    updateDay(day) {
      const current = selectDay.get(day.tripId, day.id) as TripDayRow | undefined;
      if (current) createRevisionSnapshot(day.tripId, 'Before trip day update');
      followTripDates.run(day.tripId);
      const ownDate = current && selectOwnDate.get(day.id) as { date: string | null } | undefined;
      // A day that takes its date from the trip keeps doing so when only its number changes.
      const date = ownDate?.date === null && day.date === current?.date ? null : day.date ?? null;
      const result = updateDay.run(day.dayNumber, date,
        day.startLocation ? JSON.stringify(day.startLocation) : null,
        day.endLocation ? JSON.stringify(day.endLocation) : null, day.notes, ...dayTimes(day), day.tripId, day.id);
      const [startTime, arriveTime] = dayTimes(day);
      if (current && (current.start_time !== startTime || current.arrive_time !== arriveTime)) replan(day.id, startOf({ id: day.id, start_time: startTime, arrive_time: arriveTime }));
      return Number(result.changes) > 0;
    },
    deleteDay(tripId, dayId) {
      const removed = selectDay.get(tripId, dayId) as TripDayRow | undefined;
      if (!removed) return false;
      createRevisionSnapshot(tripId, 'Before trip day deletion');
      db.exec('BEGIN IMMEDIATE');
      try {
        followTripDates.run(tripId);
        for (const { stop_id } of selectAssociations.all(dayId) as TripDayStopRow[]) noteRemoved(tripId, removed.day_number, fromStopRow(selectStop.get(stop_id) as StopRow));
        deleteDay.run(tripId, dayId);
        // Lowest first, so each number is free by the time a day takes it.
        for (const day of selectDays.all(tripId) as TripDayRow[]) if (day.day_number > removed.day_number) setDayNumber.run(day.day_number - 1, day.id);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return true;
    },
    createStop(input) {
      const stop: Stop = {
        id: randomUUID(), ...(input.placeId ? { placeId: input.placeId } : {}),
        name: input.name, category: input.category, location: structuredClone(input.location),
        ...(input.description ? { description: input.description } : {}),
        durationMinutes: input.durationMinutes,
        ...(input.notes ? { notes: input.notes } : {}),
        ...(input.details ? { details: structuredClone(input.details) } : {}),
        ...(input.mustArriveBy ? { mustArriveBy: input.mustArriveBy } : {}),
        ...(input.bookingReference ? { bookingReference: input.bookingReference } : {}),
        origin: input.origin,
      };
      insertStop.run(stop.id, stop.placeId ?? null, stop.name, stop.category, JSON.stringify(stop.location),
        stop.description ?? null, stop.durationMinutes, stop.notes ?? null, stop.origin, stop.details ? JSON.stringify(stop.details) : null, stop.mustArriveBy ?? null, stop.bookingReference ?? null);
      return stop;
    },
    getStop(id) {
      const row = selectStop.get(id) as StopRow | undefined;
      return row ? fromStopRow(row) : undefined;
    },
    updateStop(stop) {
      const tripIds = (selectTripIdsForStop.all(stop.id) as Array<{ trip_id: string }>).map(row => row.trip_id);
      for (const tripId of tripIds) createRevisionSnapshot(tripId, 'Before stop update');
      const result = updateStop.run(stop.placeId ?? null, stop.name, stop.category, JSON.stringify(stop.location),
        stop.description ?? null, stop.durationMinutes, stop.notes ?? null, stop.origin, stop.details ? JSON.stringify(stop.details) : null, stop.mustArriveBy ?? null, stop.bookingReference ?? null, stop.id);
      for (const day of selectStopDays.all(stop.id) as TripDayRow[]) {
        const startTime = startOf(day);
        if (startTime) replan(day.id, startTime);
      }
      return Number(result.changes) > 0;
    },
    deleteStop(id) {
      if (!selectStop.get(id)) return false;
      const tripIds = (selectTripIdsForStop.all(id) as Array<{ trip_id: string }>).map(row => row.trip_id);
      for (const tripId of tripIds) createRevisionSnapshot(tripId, 'Before stop deletion');
      return Number(deleteStop.run(id).changes) > 0;
    },
    addStopToDay(tripDayId, stopId, order) {
      if (!Number.isInteger(order) || order < 1) throw new RangeError('Stop order must be a positive whole number.');
      const day = selectTripIdForDay.get(tripDayId) as { trip_id: string } | undefined;
      if (!day) throw new RangeError('Trip day does not exist.');
      if (!selectStop.get(stopId)) throw new RangeError('Stop does not exist.');
      createRevisionSnapshot(day.trip_id, 'Before stop added to day');
      const association: TripDayStop = {
        id: randomUUID(), tripDayId, stopId, order, locked: false,
      };
      insertAssociation.run(association.id, tripDayId, stopId, order);
      return association;
    },
    moveStopToDay(tripDayId, stopId, toDayId) {
      const from = selectTripIdForAssociation.get(tripDayId, stopId) as { trip_id: string } | undefined;
      const to = selectTripIdForDay.get(toDayId) as { trip_id: string } | undefined;
      if (!from || from.trip_id !== to?.trip_id) return undefined;
      const order = Math.max(0, ...(selectAssociations.all(toDayId) as TripDayStopRow[]).map(row => row.visit_order)) + 1;
      createRevisionSnapshot(from.trip_id, 'Before stop moved to another day');
      moveAssociation.run(toDayId, order, tripDayId, stopId);
      return (selectAssociations.all(toDayId) as TripDayStopRow[]).map(fromAssociationRow).find(item => item.stopId === stopId);
    },
    listVisitedStops() {
      const now = JSON.stringify([dataVersion.get(), totalChanges.get()]);
      if (visits?.at !== now) visits = { at: now, list: (selectVisits.all() as unknown as Array<StopRow & { trip_id: string; trip_name: string; visited_at: string }>)
        .map(row => ({ tripId: row.trip_id, tripName: row.trip_name, visitedAt: row.visited_at, stop: fromStopRow(row) })) };
      return visits.list;
    },
    setStopVisited(tripDayId, stopId, visited, visitedAt) {
      if (typeof visited !== 'boolean') throw new TypeError('Visited state must be a boolean.');
      const currentRow = (selectAssociations.all(tripDayId) as TripDayStopRow[]).find(row => row.stop_id === stopId);
      if (!currentRow) return undefined;
      const current = fromAssociationRow(currentRow);
      if (Boolean(current.visitedAt) === visited) return current;
      // No version: a visit is what happened, not a change to the plan.
      updateAssociationVisited.run(visited ? new Date(Math.min(Date.now(), visitedAt ? Date.parse(visitedAt) : Infinity)).toISOString() : null, tripDayId, stopId);
      const updatedRow = (selectAssociations.all(tripDayId) as TripDayStopRow[]).find(row => row.stop_id === stopId);
      return updatedRow ? fromAssociationRow(updatedRow) : undefined;
    },
    listDayStops(tripDayId) {
      const rows = selectAssociations.all(tripDayId) as TripDayStopRow[];
      return rows.map(row => {
        const stop = selectStop.get(row.stop_id) as StopRow | undefined;
        if (!stop) throw new Error('Trip-day stop references a missing stop.');
        return { association: fromAssociationRow(row), stop: fromStopRow(stop) };
      });
    },
    reorderTripStops(tripId, days) {
      if (!days.length || new Set(days.map(day => day.dayId)).size !== days.length
        || days.some(day => (selectTripIdForDay.get(day.dayId) as { trip_id: string } | undefined)?.trip_id !== tripId)) {
        throw new RangeError('Every day must belong to the trip and be listed once.');
      }
      const current = days.flatMap(day => (selectAssociations.all(day.dayId) as TripDayStopRow[]).map(fromAssociationRow));
      reorderTripDayStops(current, days.flatMap(day => day.orderedStopIds));
      const from = new Map(current.map(item => [item.stopId, item]));
      const offset = Math.max(0, ...current.map(item => item.order)) + current.length + 1;
      createRevisionSnapshot(tripId, 'Before stop reordering');
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const day of days) offsetOrders.run(offset, day.dayId);
        for (const day of days) day.orderedStopIds.forEach((stopId, index) => {
          const item = from.get(stopId)!;
          if (item.tripDayId === day.dayId) setOrder.run(index + 1, day.dayId, item.id);
          else moveAssociation.run(day.dayId, index + 1, item.tripDayId, stopId);
        });
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    reorderDayStops(tripDayId, orderedStopIds) {
      const current = (selectAssociations.all(tripDayId) as TripDayStopRow[]).map(fromAssociationRow);
      const reordered = reorderTripDayStops(current, orderedStopIds);
      if (!reordered.length) return reordered;
      const offset = Math.max(...current.map(item => item.order)) + reordered.length + 1;
      const day = selectTripIdForDay.get(tripDayId) as { trip_id: string } | undefined;
      if (day) createRevisionSnapshot(day.trip_id, 'Before stop reordering');
      db.exec('BEGIN IMMEDIATE');
      try {
        offsetOrders.run(offset, tripDayId);
        for (const item of reordered) setOrder.run(item.order, tripDayId, item.id);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return reordered;
    },
    removeStopFromDay(tripDayId, stopId) {
      const day = selectTripIdForAssociation.get(tripDayId, stopId) as { trip_id: string; day_number: number } | undefined;
      if (!day) return false;
      createRevisionSnapshot(day.trip_id, 'Before stop removed from day');
      noteRemoved(day.trip_id, day.day_number, fromStopRow(selectStop.get(stopId) as StopRow));
      return Number(deleteAssociation.run(tripDayId, stopId).changes) > 0;
    },
    replaceRouteLegs(tripDayId, legs, options = {}) {
      if (!selectDayById.get(tripDayId)) throw new RangeError('Trip day does not exist.');
      const associatedStopIds = new Set((selectAssociations.all(tripDayId) as TripDayStopRow[]).map(row => row.stop_id));
      for (const [index, leg] of legs.entries()) {
        if (!Number.isInteger(leg.order) || leg.order !== index + 1) {
          throw new RangeError('Route leg order must be a contiguous sequence starting at one.');
        }
        // Only a day with no stops can have a leg that touches none: straight from its start to its end.
        if ((!leg.fromStopId && !leg.toStopId && associatedStopIds.size)
          || (leg.fromStopId && !associatedStopIds.has(leg.fromStopId))
          || (leg.toStopId && !associatedStopIds.has(leg.toStopId))) {
          throw new RangeError('Route leg stop references must belong to the selected trip day.');
        }
        if (!validLocation(leg.fromLocation) || !validLocation(leg.toLocation)) {
          throw new TypeError('Route leg endpoints must contain valid locations.');
        }
        if (!Number.isFinite(leg.distanceMetres) || leg.distanceMetres < 0
          || !Number.isFinite(leg.durationSeconds) || leg.durationSeconds < 0) {
          throw new TypeError('Route leg distance and duration must be finite non-negative values.');
        }
        if (typeof leg.provider !== 'string' || !leg.provider.trim()
          || typeof leg.calculatedAt !== 'string' || Number.isNaN(Date.parse(leg.calculatedAt))
          || (leg.geometry !== undefined && (typeof leg.geometry !== 'string' || leg.geometry.length > 200000))) {
          throw new TypeError('Route leg provider metadata is invalid.');
        }
      }
      const day = selectTripIdForDay.get(tripDayId) as { trip_id: string } | undefined;
      if (day && options.snapshot !== false) createRevisionSnapshot(day.trip_id, 'Before route recalculation');
      db.exec('BEGIN IMMEDIATE');
      try {
        deleteRouteLegs.run(tripDayId);
        for (const leg of legs) {
          insertRouteLeg.run(
            randomUUID(), tripDayId, leg.order, leg.fromStopId ?? null, leg.toStopId ?? null,
            JSON.stringify(leg.fromLocation), JSON.stringify(leg.toLocation),
            leg.distanceMetres, leg.durationSeconds, leg.provider, leg.calculatedAt, leg.geometry ?? null, tollMetresOrNull(leg.tollMetres),
          );
        }
        const startTime = startOf(selectDayStart.get(tripDayId) as TripDayRow);
        if (startTime) replan(tripDayId, startTime);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return (selectRouteLegs.all(tripDayId) as RouteLegRow[]).map(fromRouteLegRow);
    },
    listRouteLegs(tripDayId) {
      return (selectRouteLegs.all(tripDayId) as RouteLegRow[]).map(fromRouteLegRow);
    },

    listIdeas(tripId) {
      return (selectIdeas.all(tripId) as Array<{ idea_json: string }>).map(row => JSON.parse(row.idea_json) as SavedIdea);
    },
    changeIdeas(tripId, save, remove) {
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const id of remove) deleteIdea.run(tripId, id);
        for (const idea of save) saveIdea.run(tripId, idea.id, JSON.stringify(idea));
        trimIdeas.run(tripId);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    listChecklistItems(tripId) {
      return (selectChecklistItems.all(tripId) as ChecklistItemRow[]).map(fromChecklistItemRow);
    },
    createChecklistItem(tripId, text) {
      if (!selectTrip.get(tripId)) throw new RangeError('Trip does not exist.');
      const cleanText = typeof text === 'string' ? text.trim() : '';
      if (!cleanText || cleanText.length > 240) throw new TypeError('Checklist text must be between 1 and 240 characters.');
      if ((selectChecklistItems.all(tripId) as ChecklistItemRow[]).length >= 200) throw new RangeError('A trip checklist cannot contain more than 200 items.');
      const maximum = selectMaxChecklistOrder.get(tripId) as { max_order: number | null };
      const order = (maximum.max_order ?? 0) + 1;
      const now = new Date().toISOString();
      const item: TripChecklistItem = { id: randomUUID(), tripId, text: cleanText, order, createdAt: now, updatedAt: now };
      insertChecklistItem.run(item.id, tripId, item.text, item.order, now, now);
      return item;
    },
    updateChecklistItem(tripId, itemId, input) {
      const row = selectChecklistItem.get(tripId, itemId) as ChecklistItemRow | undefined;
      if (!row) return undefined;
      const current = fromChecklistItemRow(row);
      const text = input.text === undefined ? current.text : input.text.trim();
      if (!text || text.length > 240) throw new TypeError('Checklist text must be between 1 and 240 characters.');
      const completedAt = input.completed === undefined ? current.completedAt
        : input.completed ? (current.completedAt ?? new Date().toISOString()) : undefined;
      if (text === current.text && completedAt === current.completedAt) return current;
      const updatedAt = new Date().toISOString();
      updateChecklistItem.run(text, completedAt ?? null, updatedAt, tripId, itemId);
      const { completedAt: previousCompletedAt, ...withoutCompletion } = current;
      return { ...withoutCompletion, text, ...(completedAt ? { completedAt } : {}), updatedAt };
    },
    deleteChecklistItem(tripId, itemId) {
      return Number(deleteChecklistItem.run(tripId, itemId).changes) > 0;
    },
    reorderChecklistItems(tripId, orderedItemIds) {
      const current = selectChecklistItems.all(tripId) as ChecklistItemRow[];
      const currentIds = current.map(row => row.id);
      if (!Array.isArray(orderedItemIds) || orderedItemIds.length !== currentIds.length
        || new Set(orderedItemIds).size !== orderedItemIds.length
        || orderedItemIds.some(id => !currentIds.includes(id))) {
        throw new RangeError('Checklist order must include every item exactly once.');
      }
      if (orderedItemIds.length === 0) return [];
      const offset = Math.max(...current.map(row => row.item_order)) + orderedItemIds.length + 1;
      db.exec('BEGIN IMMEDIATE');
      try {
        offsetChecklistOrders.run(offset, tripId);
        for (const [index, id] of orderedItemIds.entries()) setChecklistOrder.run(index + 1, tripId, id);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return (selectChecklistItems.all(tripId) as ChecklistItemRow[]).map(fromChecklistItemRow);
    },
    applyItinerarySuggestion(tripId, expectedRevisionNumber, days, options = {}) {
      const tripRow = selectTrip.get(tripId) as TripRow | undefined;
      if (!tripRow) throw new RangeError('Trip does not exist.');
      if (!Number.isInteger(expectedRevisionNumber) || expectedRevisionNumber < 0) {
        throw new TypeError('Expected revision number must be a non-negative whole number.');
      }
      const maximum = selectMaxRevision.get(tripId) as { max_revision: number | null };
      if ((maximum.max_revision ?? 0) !== expectedRevisionNumber) {
        throw new RangeError('Trip changed after this itinerary suggestion was generated.');
      }
      if (!Array.isArray(days) || days.length === 0 || days.length > 366) {
        throw new RangeError('An applied itinerary must contain between 1 and 366 days.');
      }

      const dayRows = selectDays.all(tripId) as TripDayRow[];
      const existingDays = new Map(dayRows.map(row => [row.day_number, row]));
      const redoDay = options.redoDay;
      if (redoDay !== undefined && (days.length !== 1 || days[0]?.dayNumber !== redoDay || !existingDays.has(redoDay))) {
        throw new RangeError('Redoing a day supplies that saved day only.');
      }
      const existingAssociations = new Map<string, { dayNumber: number; order: number }>();
      // Redoing a day: its AI stops that nobody edited or locked can go; everything else must stay, in order.
      const replaceable = new Set<string>();
      for (const dayRow of dayRows) {
        const associations = selectAssociations.all(dayRow.id) as TripDayStopRow[];
        for (const row of associations) {
          if (existingAssociations.has(row.stop_id) || replaceable.has(row.stop_id)) {
            throw new RangeError('A saved stop is associated with multiple trip days and cannot be applied safely.');
          }
          if (redoDay !== undefined && dayRow.day_number !== redoDay) continue;
          if (redoDay !== undefined && row.locked !== 1 && (selectStop.get(row.stop_id) as { origin?: string } | undefined)?.origin === 'generated') replaceable.add(row.stop_id);
          else existingAssociations.set(row.stop_id, { dayNumber: dayRow.day_number, order: row.visit_order });
        }
      }

      const suppliedExisting = new Set<string>();
      const placeIds = new Set<string>();
      const dayNumbers = new Set<number>();
      for (const day of days) {
        if (!Number.isInteger(day.dayNumber) || day.dayNumber < 1 || day.dayNumber > 366 || dayNumbers.has(day.dayNumber)) {
          throw new TypeError('Applied itinerary day numbers must be unique whole numbers between 1 and 366.');
        }
        dayNumbers.add(day.dayNumber);
        if (day.date !== undefined && (typeof day.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day.date)
          || Number.isNaN(Date.parse(day.date + 'T00:00:00.000Z'))
          || new Date(day.date + 'T00:00:00.000Z').toISOString().slice(0, 10) !== day.date)) {
          throw new TypeError('Applied itinerary day dates must be real calendar dates.');
        }
        if (!Array.isArray(day.stops) || day.stops.length > 100 || !Array.isArray(day.routeLegs) || day.routeLegs.length > 500) {
          throw new RangeError('Applied itinerary day contains too many stops or route legs.');
        }
        const dayPlaceIds = new Set<string>();
        let lastKeptOrder = 0;
        for (const stop of day.stops) {
          if (typeof stop.placeId !== 'string' || !stop.placeId.trim() || stop.placeId.length > 500
            || placeIds.has(stop.placeId) || stop.place?.id !== stop.placeId
            || typeof stop.place.name !== 'string' || !stop.place.name.trim() || stop.place.name.length > 120
            || !STOP_CATEGORIES.has(stop.place.category) || !validLocation(stop.place.location)
            || !stop.place.source || typeof stop.place.source.provider !== 'string' || !stop.place.source.provider.trim()
            || (stop.place.description !== undefined && (typeof stop.place.description !== 'string' || stop.place.description.length > 2000))
            || !Number.isInteger(stop.durationMinutes) || stop.durationMinutes < 0 || stop.durationMinutes > 1440) {
            throw new TypeError('Applied itinerary contains an invalid or duplicate place stop.');
          }
          if (stop.plannedArrival !== undefined && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(stop.plannedArrival)
            || stop.plannedDeparture !== undefined && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(stop.plannedDeparture)
            || (stop.plannedArrival === undefined) !== (stop.plannedDeparture === undefined)) {
            throw new TypeError('Applied stop schedule times must both use valid 24-hour HH:mm values.');
          }
          placeIds.add(stop.placeId);
          dayPlaceIds.add(stop.placeId);
          if (stop.existingStopId) {
            const existing = existingAssociations.get(stop.existingStopId);
            if (!existing || existing.dayNumber !== day.dayNumber || suppliedExisting.has(stop.existingStopId)
              || (!options.reordered && existing.order < lastKeptOrder)) {
              throw new RangeError('Existing saved stops must remain in their original day and order.');
            }
            suppliedExisting.add(stop.existingStopId);
            lastKeptOrder = existing.order;
          }
        }
        for (const [index, leg] of day.routeLegs.entries()) {
          if (!Number.isInteger(leg.order) || leg.order !== index + 1
            || (!leg.fromPlaceId && !leg.toPlaceId)
            || (leg.fromPlaceId !== undefined && !dayPlaceIds.has(leg.fromPlaceId))
            || (leg.toPlaceId !== undefined && !dayPlaceIds.has(leg.toPlaceId))
            || !validLocation(leg.fromLocation) || !validLocation(leg.toLocation)
            || !Number.isFinite(leg.distanceMetres) || leg.distanceMetres < 0
            || !Number.isFinite(leg.durationSeconds) || leg.durationSeconds < 0
            || typeof leg.provider !== 'string' || !leg.provider.trim() || leg.provider.length > 100
            || typeof leg.calculatedAt !== 'string' || Number.isNaN(Date.parse(leg.calculatedAt))
            || (leg.geometry !== undefined && (typeof leg.geometry !== 'string' || leg.geometry.length > 200000))) {
            throw new TypeError('Applied itinerary contains an invalid route leg.');
          }
        }
      }
      if (suppliedExisting.size !== existingAssociations.size) {
        throw new RangeError('An applied itinerary must preserve every existing saved stop.');
      }

      createRevisionSnapshot(tripId, 'Before AI itinerary suggestion was applied');
      db.exec('BEGIN IMMEDIATE');
      try {
        const stopIdsByPlace = new Map<string, string>();
        const now = new Date().toISOString();
        for (const day of [...days].sort((a, b) => a.dayNumber - b.dayNumber)) {
          let dayRow = existingDays.get(day.dayNumber);
          if (!dayRow) {
            const dayId = randomUUID();
            const date = day.date ?? (tripRow.start_date
              ? new Date(Date.parse(tripRow.start_date + 'T00:00:00.000Z') + (day.dayNumber - 1) * 86_400_000).toISOString().slice(0, 10)
              : undefined);
            insertDay.run(dayId, tripId, day.dayNumber, date ?? null, null, null, '', null, null);
            dayRow = selectDay.get(tripId, dayId) as TripDayRow;
            existingDays.set(day.dayNumber, dayRow);
          } else if (day.date !== undefined && day.date !== dayRow.date) {
            throw new RangeError('An applied suggestion cannot change an existing trip-day date.');
          }

          const dayId = dayRow.id;
          if (day.startTime) setDayStart.run(day.startTime, dayId);
          for (const stopId of replaceable) {
            const stop = fromStopRow(selectStop.get(stopId) as StopRow);
            // The same place suggested again isn't gone.
            if (!day.stops.some(item => item.placeId === stop.placeId)) noteRemoved(tripId, day.dayNumber, stop);
            deleteAssociation.run(dayId, stopId);
            if (!selectTripIdsForStop.all(stopId).length) deleteStop.run(stopId);
          }
          const current = selectAssociations.all(dayId) as TripDayStopRow[];
          if (current.length) {
            const offset = Math.max(...current.map(item => item.visit_order)) + day.stops.length + 1000;
            offsetOrders.run(offset, dayId);
          }

          for (const [index, item] of day.stops.entries()) {
            let stopId: string;
            if (item.existingStopId) {
              stopId = item.existingStopId;
              setStopDuration.run(item.durationMinutes, stopId);
              updateAssociationSchedule.run(index + 1, item.plannedArrival ?? null, item.plannedDeparture ?? null, dayId, stopId);
            } else {
              stopId = randomUUID();
              insertStop.run(
                stopId, item.placeId, item.place.name, item.place.category, JSON.stringify(item.place.location),
                item.place.description ?? null, item.durationMinutes, null, 'generated',
                JSON.stringify({ address: item.place.address, website: item.place.website, openingHours: item.place.openingHours, source: item.place.source }),
                null, null,
              );
              insertAssociationSnapshot.run(
                randomUUID(), dayId, stopId, index + 1, item.plannedArrival ?? null, item.plannedDeparture ?? null, null, 0,
              );
            }
            stopIdsByPlace.set(item.placeId, stopId);
          }

          deleteRouteLegs.run(dayId);
          for (const leg of day.routeLegs) {
            const fromStopId = leg.fromPlaceId ? stopIdsByPlace.get(leg.fromPlaceId) : undefined;
            const toStopId = leg.toPlaceId ? stopIdsByPlace.get(leg.toPlaceId) : undefined;
            if ((leg.fromPlaceId && !fromStopId) || (leg.toPlaceId && !toStopId)) {
              throw new RangeError('Applied route leg references a place outside its day.');
            }
            insertRouteLeg.run(
              randomUUID(), dayId, leg.order, fromStopId ?? null, toStopId ?? null,
              JSON.stringify(leg.fromLocation), JSON.stringify(leg.toLocation),
              leg.distanceMetres, leg.durationSeconds, leg.provider, leg.calculatedAt, leg.geometry ?? null, tollMetresOrNull(leg.tollMetres),
            );
          }
          if (dayRow.arrive_time) replan(dayId, startOf(dayRow));
        }
        updateTrip.run(
          tripRow.name, tripRow.status, tripRow.start_date, tripRow.end_date, tripRow.start_location,
          tripRow.end_location, tripRow.preferences, now, tripId,
        );
        db.exec('COMMIT');
        return buildSnapshot(tripId);
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    createRevision(tripId, reason) {
      return createRevisionSnapshot(tripId, reason, 0);
    },
    listRevisions(tripId) {
      return (selectRevisions.all(tripId) as Array<Omit<RevisionRow, 'snapshot'>>).map(row => ({
        id: row.id, tripId: row.trip_id, revisionNumber: row.revision_number, createdAt: row.created_at,
        ...(row.reason ? { reason: row.reason } : {}),
      }));
    },
    getRevision(tripId, revisionId) {
      const row = selectRevision.get(tripId, revisionId) as RevisionRow | undefined;
      if (!row) return undefined;
      return {
        id: row.id, tripId: row.trip_id, revisionNumber: row.revision_number, createdAt: row.created_at,
        ...(row.reason ? { reason: row.reason } : {}),
        snapshot: JSON.parse(row.snapshot),
      };
    },
    restoreRevision(tripId, revisionId) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const revisionRow = selectRevision.get(tripId, revisionId) as RevisionRow | undefined;
        if (!revisionRow) throw new RangeError('Trip revision does not exist.');
        const target = JSON.parse(revisionRow.snapshot) as TripSnapshot;
        if (target.trip.id !== tripId || !Array.isArray(target.days)
          || target.days.some(item => item.day.tripId !== tripId)) {
          throw new TypeError('Trip revision snapshot does not match its owning trip.');
        }

        const currentSnapshot = buildSnapshot(tripId);
        const maximum = selectMaxRevision.get(tripId) as { max_revision: number | null };
        const backupNumber = (maximum.max_revision ?? 0) + 1;
        const backupId = randomUUID();
        const backupCreatedAt = new Date().toISOString();
        const backupReason = `Before restoring version ${revisionRow.revision_number}`;
        saveRevision(backupId, tripId, backupNumber, backupCreatedAt, backupReason, currentSnapshot, 1);

        const restored = applySnapshot(tripId, target, currentSnapshot);
        db.exec('COMMIT');
        return restored;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    stepChange(tripId, step, withinSeconds = Infinity) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const undo = step === 'undo', rows = selectSteps.all(tripId, undo ? 1 : 2) as Array<{ id: string; created_at: string }>;
        const last = undo ? rows[0] : rows.at(-1), oldest = Date.now() - withinSeconds * 1000;
        if (!last || Date.parse(last.created_at) < oldest) { db.exec('ROLLBACK'); return undefined; }
        let from = last;
        if (undo) for (const row of rows.slice(1)) {
          if (Date.parse(from.created_at) - Date.parse(row.created_at) >= ONE_STEP_MS || Date.parse(row.created_at) < oldest) break;
          // The step's newest version stays, holding what redo needs, so version numbers never go back to one already used.
          if (from !== last) deleteRevision.run(from.id);
          from = row;
        }
        const target = JSON.parse((selectRevision.get(tripId, from.id) as RevisionRow).snapshot) as TripSnapshot, current = buildSnapshot(tripId);
        if (from !== last) deleteRevision.run(from.id);
        const trip = applySnapshot(tripId, target, current);
        swapRevision.run(JSON.stringify(current), undo ? 2 : 1, last.id);
        db.exec('COMMIT');
        return trip;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    listRemovedStops(tripId) {
      return (selectRemoved.all(tripId) as Array<{ day_number: number; removed_at: string; stop_json: string }>)
        .map(row => ({ stop: JSON.parse(row.stop_json) as Stop, dayNumber: row.day_number, removedAt: row.removed_at }));
    },
    putBackStop(tripId, stopId) {
      const removed = this.listRemovedStops(tripId).find(item => item.stop.id === stopId);
      const days = selectDays.all(tripId) as TripDayRow[], day = days.find(item => item.day_number === removed?.dayNumber) ?? days.at(-1);
      if (!removed || !day) return undefined;
      const { stop } = removed;
      if (!selectStop.get(stopId)) {
        insertStop.run(stop.id, stop.placeId ?? null, stop.name, stop.category, JSON.stringify(stop.location),
          stop.description ?? null, stop.durationMinutes, stop.notes ?? null, stop.origin, stop.details ? JSON.stringify(stop.details) : null, stop.mustArriveBy ?? null, stop.bookingReference ?? null);
      }
      const last = (selectAssociations.all(day.id) as TripDayStopRow[]).at(-1)?.visit_order ?? 0;
      return { association: this.addStopToDay(day.id, stopId, last + 1), stop };
    },
    listAppSettings() {
      const rows = selectAppSettings.all() as Array<{ key: string; value: string }>;
      return Object.fromEntries(rows.map(row => [row.key, row.value]));
    },
    saveAppSettings(values) {
      const upsert = db.prepare('INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at');
      const remove = db.prepare('DELETE FROM app_settings WHERE key = ?');
      const now = new Date().toISOString();
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const [key, value] of Object.entries(values)) {
          if (value === null) remove.run(key); else upsert.run(key, value, now);
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    listTripSharing() {
      const out = new Map<string, TripSharing>();
      // An expired link counts as off.
      const now = new Date().toISOString();
      const link = (row: Record<string, string | number | null>, kind: ShareLinkKind): ShareLinkState => {
        const expiresAt = row[kind + '_link_expires_at'] as string | null, sealed = row[kind + '_link_sealed'] as string | null;
        if (!row[kind + '_link_hash'] || (expiresAt && expiresAt <= now)) return { link: false };
        return { link: true, ...(expiresAt ? { linkExpiresAt: expiresAt } : {}), ...(row[kind + '_link_home'] ? { linkShowsHome: true } : {}), ...(sealed ? { linkSealed: sealed } : {}), ...(kind === 'share' && row.share_link_shows ? { linkDrive: JSON.parse(row.share_link_shows as string) as DriveExtra[] } : {}) };
      };
      for (const row of db.prepare(`SELECT id, owner_id, share_link_hash, share_link_expires_at, share_link_home, share_link_sealed, share_link_shows,
        codriver_link_hash, codriver_link_expires_at, codriver_link_home, codriver_link_sealed FROM trips`).all() as Array<Record<string, string | number | null>>) {
        out.set(row.id as string, { ownerId: row.owner_id as string | null, shares: [], ...link(row, 'share'), coDriver: link(row, 'codriver') });
      }
      for (const row of db.prepare('SELECT trip_id, user_id, access FROM trip_shares').all() as Array<{ trip_id: string; user_id: string; access: TripShare['access'] }>) out.get(row.trip_id)?.shares.push({ userId: row.user_id, access: row.access });
      return out;
    },
    setTripOwner(tripId, userId) {
      return db.prepare('UPDATE trips SET owner_id = ? WHERE id = ?').run(userId, tripId).changes > 0;
    },
    setShareLinkHash(tripId, hash, expiresAt, showHome, sealed, kind = 'share', drive) {
      const changed = db.prepare(`UPDATE trips SET ${kind}_link_hash = ?, ${kind}_link_expires_at = ?, ${kind}_link_home = ?, ${kind}_link_sealed = ? WHERE id = ?`).run(hash, hash ? expiresAt ?? null : null, hash && showHome ? 1 : 0, hash ? sealed ?? null : null, tripId).changes > 0;
      if (kind === 'share') db.prepare('UPDATE trips SET share_link_shows = ? WHERE id = ?').run(hash && drive ? JSON.stringify(drive) : null, tripId);
      return changed;
    },
    setShareLinkDrive(tripId, drive) {
      return db.prepare('UPDATE trips SET share_link_shows = ? WHERE id = ? AND share_link_hash IS NOT NULL AND share_link_shows IS NOT NULL').run(JSON.stringify(drive), tripId).changes > 0;
    },
    tripIdForShareLink(hash, kind = 'share') {
      return (db.prepare(`SELECT id FROM trips WHERE ${kind}_link_hash = ? AND (${kind}_link_expires_at IS NULL OR ${kind}_link_expires_at > ?)`).get(hash, new Date().toISOString()) as { id: string } | undefined)?.id;
    },
    setTripShares(tripId, shares) {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('DELETE FROM trip_shares WHERE trip_id = ?').run(tripId);
        const insert = db.prepare('INSERT INTO trip_shares (trip_id, user_id, access) VALUES (?, ?, ?)');
        for (const share of shares) insert.run(tripId, share.userId, share.access);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    listUsers() {
      return (db.prepare('SELECT * FROM users ORDER BY name COLLATE NOCASE').all() as unknown as UserRow[]).map(fromUserRow);
    },
    getUser(id) {
      const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
      return row ? fromUserRow(row) : undefined;
    },
    getUserSecrets(name) {
      const row = db.prepare('SELECT * FROM users WHERE name = ?1 COLLATE NOCASE OR email = ?1 COLLATE NOCASE ORDER BY email = ?1 COLLATE NOCASE DESC').get(name) as UserRow | undefined;
      return row ? { ...fromUserRow(row), ...(row.password_hash ? { passwordHash: row.password_hash } : {}), ...(row.setup_hash ? { setupHash: row.setup_hash } : {}), ...(row.setup_expires_at ? { setupExpiresAt: row.setup_expires_at } : {}) } : undefined;
    },
    createUser(input) {
      const id = randomUUID(), now = new Date().toISOString();
      try {
        db.prepare('INSERT INTO users (id, name, email, display_name, role, password_hash, setup_hash, setup_expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(id, input.name, input.email ?? null, input.displayName ?? null, input.role, input.passwordHash ?? null, input.setupHash ?? null, input.setupExpiresAt ?? null, now);
      } catch (error) {
        if (error instanceof Error && /UNIQUE.*email/.test(error.message)) throw new RangeError('Someone else already has this email.');
        if (error instanceof Error && /UNIQUE/.test(error.message)) throw new RangeError('A person with this name already exists.');
        throw error;
      }
      return this.getUser(id)!;
    },
    updateUser(id, patch) {
      const sets: string[] = [], values: Array<string | null> = [];
      if (patch.email !== undefined) { sets.push('email = ?'); values.push(patch.email); }
      if (patch.displayName !== undefined) { sets.push('display_name = ?'); values.push(patch.displayName); }
      if (patch.role) { sets.push('role = ?'); values.push(patch.role); }
      if (patch.passwordHash !== undefined) { sets.push('password_hash = ?'); values.push(patch.passwordHash); }
      if (patch.setupHash !== undefined) { sets.push('setup_hash = ?'); values.push(patch.setupHash); }
      if (patch.setupExpiresAt !== undefined) { sets.push('setup_expires_at = ?'); values.push(patch.setupExpiresAt); }
      try { if (sets.length) db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...values, id); }
      catch (error) { if (error instanceof Error && /UNIQUE/.test(error.message)) throw new RangeError('Someone else already has this email.'); throw error; }
      return this.getUser(id);
    },
    deleteUser(id) {
      return Number(db.prepare('DELETE FROM users WHERE id = ?').run(id).changes) > 0;
    },
    getUserPreferences(userId) {
      const rows = db.prepare('SELECT key, value_json FROM user_preferences WHERE user_id = ?').all(userId) as Array<{ key: string; value_json: string }>;
      return Object.fromEntries(rows.map(row => [row.key, JSON.parse(row.value_json)]));
    },
    saveUserPreferences(userId, values) {
      const save = db.prepare('INSERT INTO user_preferences (user_id, key, value_json) VALUES (?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value_json = excluded.value_json');
      db.exec('BEGIN IMMEDIATE');
      try { for (const [key, value] of Object.entries(values)) save.run(userId, key, JSON.stringify(value)); db.exec('COMMIT'); }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    createSession(tokenHash, userId, expiresAt) {
      const now = new Date().toISOString();
      db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
      db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(tokenHash, userId, now, expiresAt);
    },
    getSessionUser(tokenHash, now) {
      const row = db.prepare('SELECT users.*, sessions.created_at AS signed_in_at FROM sessions JOIN users ON users.id = sessions.user_id WHERE token_hash = ? AND expires_at > ?').get(tokenHash, now) as (UserRow & { signed_in_at: string }) | undefined;
      return row ? { ...fromUserRow(row), signedInAt: row.signed_in_at } : undefined;
    },
    deleteSession(tokenHash) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    },
    deleteUserSessions(userId, exceptTokenHash) {
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(userId, exceptTokenHash ?? '');
    },
    createApiKey({ userId, name, scope, keyHash }) {
      const row = { id: randomUUID(), name, scope, created_at: new Date().toISOString(), last_used_at: null };
      db.prepare('INSERT INTO api_keys (id, user_id, name, scope, key_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(row.id, userId, name, scope, keyHash, row.created_at);
      return fromApiKeyRow(row);
    },
    listApiKeys(userId) {
      return (db.prepare('SELECT id, name, scope, created_at, last_used_at FROM api_keys WHERE user_id = ? ORDER BY created_at').all(userId) as unknown as ApiKeyRow[]).map(fromApiKeyRow);
    },
    getApiKeyUser(keyHash) {
      const row = db.prepare('SELECT users.*, api_keys.id AS key_id, api_keys.name AS key_name, api_keys.scope AS key_scope, api_keys.created_at AS key_created_at, api_keys.last_used_at AS key_last_used_at FROM api_keys JOIN users ON users.id = api_keys.user_id WHERE key_hash = ?').get(keyHash) as (UserRow & { key_id: string; key_name: string; key_scope: ApiKeyScope; key_created_at: string; key_last_used_at: string | null }) | undefined;
      return row ? { user: fromUserRow(row), key: fromApiKeyRow({ id: row.key_id, name: row.key_name, scope: row.key_scope, created_at: row.key_created_at, last_used_at: row.key_last_used_at }) } : undefined;
    },
    touchApiKey(id, at) {
      db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(at, id);
    },
    deleteApiKey(userId, id) {
      return Number(db.prepare('DELETE FROM api_keys WHERE id = ? AND user_id = ?').run(id, userId).changes) > 0;
    },
    close() {
      db.close();
    },
  };
}
