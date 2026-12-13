import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

export const packages = {
  "uplot.js": {
    path: "uplot@1.6.32/dist/uPlot.iife.min.js",
    sha: "19c8d4c6ad88929a79f4ae49d6f7161566dfd0ba3d15cc495e974f787eb78f1f",
  },
  "uplot.css": {
    path: "uplot@1.6.32/dist/uPlot.min.css",
    sha: "df630c6a8d6f8eeaff264b50f73ce5b114f646ffd9a0bb74f049b0a00135fa04",
  },
  "lwc.js": {
    path: "lightweight-charts@5.4.0/dist/lightweight-charts.standalone.production.js",
    sha: "c46c8cf0ece6dbb2c827220ac3c4f530b839766b3f87ec604c6e4a4587f48cbd",
  },
  "echarts.js": {
    path: "echarts@6.1.0/dist/echarts.min.js",
    sha: "b66b25aeb4df84e33199dc21694014d336d222cbd9deb0e5a7c14bd6aa0d0fd0",
  },
  "highcharts.js": {
    path: "highcharts@12.4.0/highstock.js",
    sha: "9e5e2fd384c91aef4ef45c314447b84b5953ed74def6d56aaff5b4d123edc97a",
  },
  "amcharts/index.js": {
    url: "https://cdn.amcharts.com/lib/version/5.14.4/index.js",
    sha: "e0284e2c56c950bc93178d6fd50742e8c0f89962b045cb47f79debe7993af13c",
  },
  "amcharts/xy.js": {
    url: "https://cdn.amcharts.com/lib/version/5.14.4/xy.js",
    sha: "a77f039c9f05f2e01d2691cbd972007f1c7af688d92d6d97480b755524f83276",
  },
  "amcharts/stock.js": {
    url: "https://cdn.amcharts.com/lib/version/5.14.4/stock.js",
    sha: "bc15f8fdf08186e733850181e3f82643d44f7154693f96ec5cf7139ce682abdb",
  },
  "d3.js": {
    path: "d3@7.9.0/dist/d3.min.js",
    sha: "f2094bbf6141b359722c4fe454eb6c4b0f0e42cc10cc7af921fc158fceb86539",
  },
};

export const libraries = {
  local: { version: "workspace", scripts: [] },
  lwc: { version: "5.4.0", scripts: ["lwc.js"] },
  uplot: { version: "1.6.32", scripts: ["uplot.js"], style: "uplot.css" },
  echarts: { version: "6.1.0", scripts: ["echarts.js"] },
  highcharts: { version: "12.4.0", scripts: ["highcharts.js"] },
  amcharts: { version: "5.14.4", scripts: ["amcharts/index.js", "amcharts/xy.js", "amcharts/stock.js"] },
  d3: { version: "7.9.0", scripts: ["d3.js"] },
};

const checksum = (data) => createHash("sha256").update(data).digest("hex");

export async function referenceAssets(allowNetwork) {
  const directory = resolve(
    process.env.BENCH_ASSET_DIR || tmpdir(),
    "twelve-data-comparison-assets",
  );
  const assets = new Map();
  for (const [name, { path, sha, url = "https://cdn.jsdelivr.net/npm/" + path }] of Object.entries(packages)) {
    const file = resolve(directory, name);
    let data;
    try {
      data = await readFile(file);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      if (!allowNetwork) {
        throw new Error(
          "Reference bundles are missing in " +
            directory +
            ". Run with --fetch-assets once to download the pinned comparison bundles.",
        );
      }
    }
    if (!data) {
      const response = await fetch(url, {
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok)
        throw new Error(
          "Could not download " + url + " (" + response.status + ")",
        );
      data = Buffer.from(await response.arrayBuffer());
      if (checksum(data) !== sha)
        throw new Error("Unexpected reference bundle from CDN: " + name);
      await mkdir(resolve(file, ".."), { recursive: true });
      await writeFile(file, data, { flag: "wx" });
    }
    if (checksum(data) !== sha) throw new Error("Checksum mismatch: " + file);
    assets.set(name, data);
  }
  return assets;
}
