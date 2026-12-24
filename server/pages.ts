const PAGES = /^\/(?:|settings|admin(?:\/[\w-]+)?|journal(?:\/[^/]+(?:\/(?:plan|map))?)?|trips\/[^/]+(?:\/drive)?)$/;
/** Whether an address is one of the app's own pages, all of them web/index.html: web/app.js (pageNow and openPage) shows the right one. */
export const isPage = (path: string): boolean => PAGES.test(path);
