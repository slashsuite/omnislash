


declare const __BUILD_COMMIT__: string | undefined;

export const BUILD_COMMIT_META = {
  name: "build-commit",
  content: typeof __BUILD_COMMIT__ === "string" ? __BUILD_COMMIT__ : "unknown",
};
