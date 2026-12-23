# Google Maps details

With a Google Maps key, a stop's details get a **Google photos and reviews** button. It shows Google's own card for the place: photos, rating, reviews, opening hours and phone number, where Google has them.

It is optional. Links that open a stop or a day in Google Maps need no key: see [Google Maps navigation](Google-Maps-Navigation).

> **Not tested against Google yet.** It was built from Google's documentation and checked against a stand-in. If **Try it** shows a problem, please report it.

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

## Cost

Opening the card uses about 2 requests: one to find the place and one to show it. Google's price in December 2026 is 10,000 free requests a month, then US$1 per 1,000. Check [Google's price list](https://developers.google.com/maps/billing-and-pricing/pricing), as it can change. Trip asks Google nothing until someone presses the button.

## The key is visible to people who sign in

Google's card runs in the browser, so the browser needs the key. Trip gives it only to people who are signed in, encrypts it when saved in the app and leaves it out of backups. The website and API restrictions are what stop anyone using it elsewhere, so don't skip step 4.

## What goes to Google

When someone presses the button, their browser sends Google the stop's name and position, and Google sees their IP address, as on any page with Google Maps in it. [Google's terms](https://maps.google.com/help/terms_maps/) and [privacy policy](https://policies.google.com/privacy) apply.

Google's terms don't let Trip keep its photos, reviews or hours, so they are never saved, exported or available offline.

## If it doesn't work

| Message | What to check |
|---|---|
| Google refused the request | Both APIs are enabled, billing is linked, the website restriction matches the address you are using now, and the daily limit isn't used up. |
| Google found no place with this name | Trip looks within about 5 km of the stop for its name. Rename the stop to what Google calls it. |
| Couldn't reach Google | An ad or tracker blocker can stop Google's script. |
| It shows the wrong place | Press **Not this place?** to choose from the other matches. |
