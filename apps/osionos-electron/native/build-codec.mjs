// Bundles the app's own .omd codec (apps/osionos/app/src/features/page-file) into one ESM file
// for the files-only Local edition (groot ADR 0092): the local API stores pages with the exact
// encoder the app's IDE view uses, never a second copy of it.
// Usage: CODEC_DEPS=<dir with esbuild and zod installed> node native/build-codec.mjs [out]
// e.g. npm i --prefix "$CODEC_DEPS" --no-save esbuild@0.25.10 zod@4
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const appSrc = resolve(here, "..", "..", "osionos", "app", "src");
const deps = process.env.CODEC_DEPS;
if (!deps) throw new Error("set CODEC_DEPS to a folder where esbuild and zod are installed");
const { build } = createRequire(join(resolve(deps), "package.json"))("esbuild");
const out = resolve(process.argv[2] || join(here, ".generated", "omdCodec.mjs"));

await build({
  stdin: {
    contents: [
      'export { pageToFile, fileToPage } from "@/features/page-file/model/pageFileCodec";',
      'export { splitFrontMatter, joinFrontMatter } from "@/features/page-file/model/frontMatter";',
      'export { sanitizeLinkBlockFields } from "@/entities/block/model/linkBlocks";',
      'export { rendersTheSame } from "@/features/page-file/model/bodyFidelity";',
      'export { normalizeAppAddress, customAppWrite, appAddressChanged } from "../scripts/bridge-custom-app-rules.mjs";',
      'export { readEndpoints, healthUrl, classOfResolvedAddress } from "@/features/marketplace/model/appEndpoints";',
      'export { parseDroppedFile } from "@/features/marketplace/model/droppedApp";',
      // The bridge's page-graph builder (no imports): the Second Brain reads one shape everywhere.
      'export { pagesToGraph } from "../scripts/bridge-graph.mjs";',
      // The bridge's board contract (no I/O): a board kept in a folder is one the bridge would take.
      'export * as boardContract from "../scripts/bridge-whiteboard-contract.mjs";',
    ].join("\n"),
    resolveDir: appSrc, loader: "ts",
  },
  bundle: true, platform: "node", format: "esm", target: "node20", outfile: out,
  alias: { "@": appSrc }, tsconfig: resolve(appSrc, "..", "tsconfig.json"),
  nodePaths: [join(resolve(deps), "node_modules")], minifySyntax: true, legalComments: "none", logLevel: "warning",
});
console.log(`omd codec -> ${out}`);
