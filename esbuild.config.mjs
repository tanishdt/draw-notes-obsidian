import esbuild from "esbuild";
const prod = process.argv.includes("production");
const ctx = await esbuild.context({
  entryPoints: ["src/main.ts"], bundle: true, outfile: "main.js", format: "cjs", target: "es2021",
  external: ["obsidian", "electron"], sourcemap: prod ? false : "inline", minify: prod, logLevel: "info",
});
if (prod) { await ctx.rebuild(); await ctx.dispose(); } else await ctx.watch();
