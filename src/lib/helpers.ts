// Small path helpers shared across the app.

/** Prefix a public-asset path with Vite's BASE_URL so it works under a sub-path deploy. */
export const toAbsoluteUrl = (pathname: string) =>
  import.meta.env.BASE_URL + pathname;
