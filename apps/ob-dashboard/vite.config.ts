import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { buildCommit } from "../../platform/dashboard-kit/src/build-commit.ts";



export default defineConfig({
  resolve: { tsconfigPaths: true },

  define: { __BUILD_COMMIT__: JSON.stringify(buildCommit()) },
  ssr: { external: ["bun:sqlite", "bun"] },
  build: { rolldownOptions: { external: ["bun", "bun:sqlite"] } },
  plugins: [tailwindcss(), tanstackStart(), viteReact(), {
    name: "check-client-assets",
    apply: "build",
    generateBundle(_, bundle) {
      if (this.environment.name !== "client") return;
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        const builtin = [...chunk.imports, ...chunk.dynamicImports].find(id => id.startsWith("bun:"));
        if (builtin) this.error(`${chunk.fileName} imports ${builtin}`);
        if (chunk.code.includes("OMNISLASH_")) this.error(`${chunk.fileName} contains OMNISLASH_`);
      }
    },
  }],


  test: {
    include: ["src/route-tests/*.vitest.tsx"],
  },
});
