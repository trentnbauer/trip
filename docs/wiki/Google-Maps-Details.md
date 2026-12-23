# Google Maps details

With a Google Maps key, Trip shows what Google knows about each stop you open:

- **Selecting a pin on the map**, of a stop or an AI idea, shows Google's photo, rating and whether it is open now.
- **A stop's details** show its photos, rating, reviews, opening hours and phone number, where Google has them.

**Wikimedia is the backup.** Its photos are shown when Google doesn't have the place, can't be reached or refuses, or when the month's free requests are used up. When Google has the place but no photo of it, its card shows without one: Google doesn't tell Trip that a photo is missing.

It is optional. Links that open a stop or a day in Google Maps need no key: see [Google Maps navigation](Google-Maps-Navigation).

**Trip can't use Google's opening hours.** Its terms let Trip show them on Google's card, not read or save them. While Google's card shows, a stop's details leave out Trip's own hours. They still count: the warning that a stop is closed, and **Best order**, go by OpenStreetMap's hours or the ones you type under **Edit**: see [Planning a trip](Planning-a-trip#routes-and-warnings).

> **Partly tested against Google.** The card in a stop's details has been seen working with a real key. The rest, such as what happens when Google refuses or the free requests run out, was checked against a stand-in. If something looks wrong, please report it.

## Get a key

An admin sets this up under **Admin settings → Maps & places → Google Maps**, which lists the same steps with your own address filled in.

1. [Create a Google Cloud project](https://console.cloud.google.com/projectcreate) and link a billing account to it. Google asks for a card even if you stay within the free amount.
2. In the [list of Google Maps APIs](https://console.cloud.google.com/google/maps-apis/api-list), enable **Maps JavaScript API** and **Places UI Kit**.
3. In [Keys & Credentials](https://console.cloud.google.com/google/maps-apis/credentials), choose **Create credentials**, then **API key**.
4. Restrict the key:
   - **Websites:** every address you open Trip at, such as `https://trip.example.com/*`.
   - **APIs:** Maps JavaScript API and Places UI Kit.
5. In [Quotas](https://console.cloud.google.com/google/maps-apis/quotas), lower the Places UI Kit limit to 300 requests a day. That keeps a month under Google's free 10,000.
6. Paste the key in Trip, save it, then press **Try it**. A new key can take a few minutes to work.

You can set `GOOGLE_MAPS_API_KEY` in `.env` instead. The switch on the card, or `GOOGLE_MAPS_DISABLE=true`, turns it off and keeps the key.

## Cost, and when Trip stops asking

Google gives 10,000 requests a month free, then charges US$1 per 1,000 (its price in December 2026; check [Google's price list](https://developers.google.com/maps/billing-and-pricing/pricing)). Trip counts its requests and **stops at 10,000**. Wikimedia's photos are shown until Google's count starts again, at midnight Pacific time on the 1st. The Google Maps card in Admin settings shows how many are used.

| What | Requests |
|---|---|
| Opening a stop for the first time | 2: one to find the place, one to show it |
| Opening it again, by anyone, for a year | 1 |
| Going back to a stop in the details panel without closing Trip | 0, for the last 8 stops |
| A place Google doesn't have | 1, then none for 30 days, unless you press **Look again** |

So 10,000 requests is about 5,000 to 10,000 stops opened each month. The daily limit in step 5 can stop Google earlier on a very busy day. Trip can only count its own requests: use the key, and its billing account's free amount, for nothing else.

## The key is visible to people who sign in

Google's card runs in the browser, so the browser needs the key. Trip gives it only to people who are signed in, encrypts it when saved in the app and leaves it out of backups. The website and API restrictions are what stop anyone using it elsewhere, so don't skip step 4.

## What goes to Google

When someone opens a stop, their browser sends Google the stop's name and position, and Google sees their IP address, as on any page with Google Maps in it. [Google's terms](https://maps.google.com/help/terms_maps/) and [privacy policy](https://policies.google.com/privacy) apply. People who open a read-only link never load anything from Google.

## What Trip saves

Trip saves **which Google place a stop is** (its place ID), in `google-places.sqlite` in the data folder. [Google's terms](https://cloud.google.com/maps-platform/terms/maps-service-terms) let apps keep that. They don't let apps keep photos, links to photos, reviews, ratings or hours, so those are asked for each time a stop is opened, and are never exported or available offline. The file isn't in backups. Without it, each place is searched for once more and the month's count starts again.

## If it doesn't work

| Message | What to check |
|---|---|
| Google refused the request | Both APIs are enabled, billing is linked, the website restriction matches the address you are using now, and the daily limit isn't used up. |
| Google found no place with this name | Press **Look again**. Trip looks within about 5 km of the stop for its name. Rename the stop to what Google calls it. |
| This month's free Google requests are used up | Nothing is wrong. Google's photos and reviews come back on the 1st. |
| Couldn't reach Google | An ad or tracker blocker can stop Google's script. |
| It shows the wrong place | Press **Not this place?** in the stop's details and choose from the matches. Trip remembers it for everyone. |

After Google refuses or can't be reached, Trip waits 10 minutes before asking it again.
