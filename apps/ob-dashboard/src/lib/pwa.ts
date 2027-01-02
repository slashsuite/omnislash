



const PWA_THEME_COLOR = "#181825";

export const VIEWPORT = "width=device-width, initial-scale=1, viewport-fit=cover";

export const PWA_META = [
  { name: "theme-color", content: PWA_THEME_COLOR },
  { name: "mobile-web-app-capable", content: "yes" },
  { name: "apple-mobile-web-app-capable", content: "yes" },
  { name: "apple-mobile-web-app-status-bar-style", content: "default" },
  { name: "apple-mobile-web-app-title", content: "OmniSlash" },
];

export const PWA_LINKS = [


  { rel: "manifest", href: "/manifest.webmanifest", crossOrigin: "use-credentials" as const },
  { rel: "apple-touch-icon", sizes: "180x180", href: "/apple-touch-icon.png" },
];
