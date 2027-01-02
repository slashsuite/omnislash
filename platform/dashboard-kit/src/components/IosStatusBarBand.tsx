






const CLASS = [
  "fixed inset-x-0 top-0 h-3 z-[2147483647] pointer-events-none",
  "bg-white bg-clip-text",
  "hidden [@media(display-mode:standalone)]:block",
].join(" ");

export function IosStatusBarBand() {
  return <div aria-hidden="true" data-ios-status-bar-band className={CLASS} />;
}
