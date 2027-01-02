import { Button, Callout } from "@slashsuite/ui-react";
import { useEffect, useState } from "react";
import { registerServiceWorker } from "../lib/registerSw.ts";




export function PwaRegister({ appName = "OmniSlash" }: { appName?: string } = {}) {
  const [updated, setUpdated] = useState(false);
  useEffect(() => {
    registerServiceWorker(() => setUpdated(true));
  }, []);
  if (!updated) return null;
  return (
    <div className="fixed inset-x-0 bottom-0 z-50 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
      <Callout
        tone="info"
        title="Update available"
        actions={<Button size="sm" onClick={() => window.location.reload()}>Reload</Button>}
      >
        {appName} was updated. Reload to use the new version.
      </Callout>
    </div>
  );
}
