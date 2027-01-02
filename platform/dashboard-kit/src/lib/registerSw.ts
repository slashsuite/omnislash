


export function registerServiceWorker(onUpdate: () => void): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  const container = navigator.serviceWorker;


  const hadController = container.controller !== null;
  container.addEventListener("controllerchange", () => {
    if (hadController) onUpdate();
  });

  void container.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch((error) => console.warn("service worker registration failed", error));
}
