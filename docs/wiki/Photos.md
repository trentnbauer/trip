# Photos

On a finished trip's page in the [Journal](Trip-Journal), choose **Add photos**. On any other trip, open **Journal › Photos**. During a trip, **Add photos** is also in the phone's **Drive** view, and in driving mode while you're stopped. With no signal, photos [wait on your phone](On-the-road#with-no-signal). Trip takes JPEG, PNG and WebP, up to 20 MB each. HEIC isn't supported, so set an iPhone to share or save as JPEG. A trip can hold 2,000 photos, and the server 20 GiB in all.

## Where photos go on the map

| The photo has | What happens |
|---|---|
| GPS from the camera | It goes on the map where it was taken. Within 250 m of a stop you've visited, it is added to that stop. |
| A time but no GPS | It goes where a [recorded track](GPX) was at that time. With no track then, it goes to the stop you visited around that time: from 5 minutes before you marked it to 30 minutes after. Move the pin if that's wrong. If neither fits, it goes under its day, and Trip asks where it was when you add it to a finished trip. |
| Neither | Trip asks where it was when you add it to a finished trip: choose a stop, pin it on the map, or leave it off the map. On other trips, choose **Pin on map** and click the spot. |

Photos added with **＋ Photos** on a day go under that day, whatever date the camera gave them.

Cameras often record the time without a time zone. Trip reads those in the time zone of the trip's starting place. If the camera was on another one, choose it under **Time zone** in Trip settings: photos placed by their time are then placed again, and photos you pinned by hand stay put.

Photos close together share one pin with a count. Zoom in to separate them.

## When a photo has no location

Trip uses what is written inside the file, and sends it to your server unchanged. If the location is missing, it was taken out before Trip got the photo:

- **Android's photo picker** takes the location out. In Chrome, **Add photos** therefore opens the file browser. Pick the photo there, from **Images** or the camera's folder (*DCIM/Camera*). Choosing Google Photos inside it can still give a copy without a location.
- **Chat and other apps** often save copies with no location, and some with no date either.
- **The camera** only writes it when its own location setting is on.

To check on a computer, look at the file's properties for *Date taken* and *GPS*.

## Privacy

- The original file is kept as uploaded, **including its GPS position**. Everyone who can open the trip can open the originals, even people who can only view it.
- A [link to a finished drive](Sharing-trips#link-to-a-finished-drive) shows its photos unless you untick them, without the ones taken near home or with no sure place, and with no location left in the files. Other links never show photos. A [downloaded journal](Trip-Journal) has small copies with no location in them.
- Removing a photo wipes it from the database. Backups made earlier still have it until they are deleted.

## API

These need a sign-in session, or an [API key](API) under `/api/v1`. Send the image itself as the request body, with its `Content-Type`; multipart forms aren't supported.

| Method | Route | What it does |
|---|---|---|
| GET | `/api/trips/:id/photos` | Lists the photos' details. |
| POST | `/api/trips/:id/photos` | Uploads one image. Optional `x-trip-day-id` and `x-trip-stop-id` headers attach it to a day and stop. An optional `x-photo-id` header, a UUID in lower case, names the photo, so one sent twice is kept once. |
| GET | `/api/trips/:id/photos/:photoId` | One photo's details. |
| PATCH | `/api/trips/:id/photos/:photoId` | Pins it: `{ "latitude": …, "longitude": … }`, with `dayId` and `stopId` to add it to a stop. |
| GET | `/api/trips/:id/photos/:photoId/original` | The original image. |
| GET | `/api/trips/:id/photos/:photoId/thumbnail` | A WebP copy, 640 px at most on its longest side. |
| DELETE | `/api/trips/:id/photos/:photoId` | Deletes the photo. |

The file type is checked from the file's contents, not its name. Past the limits an upload answers 413.
