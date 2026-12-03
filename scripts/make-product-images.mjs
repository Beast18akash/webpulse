import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const projectDirectory = join(scriptDirectory, "..");
const products = JSON.parse(
  await readFile(join(projectDirectory, "data", "products.json"), "utf8"),
);
const originalDirectory = join(projectDirectory, "photos-original");
const outputDirectory = join(projectDirectory, "public", "products");
const reportDirectory = join(projectDirectory, "reports");
const photoSources = {
  smartphone:
    "https://www.pexels.com/photo/a-smartphone-with-blank-screen-on-a-blue-and-brown-surface-6373164/",
  "wireless-earbuds":
    "https://www.pexels.com/photo/black-wireless-earbuds-on-yellow-background-33797659/",
  "bluetooth-speaker":
    "https://www.pexels.com/photo/black-twitter-speaker-128611/",
  "power-bank":
    "https://www.pexels.com/photo/white-power-bank-and-blue-coated-wires-4072683/",
  "smart-watch":
    "https://commons.wikimedia.org/wiki/File:Huawei_Smartwatch_(Band_4).jpg",
  "basmati-rice":
    "https://www.pexels.com/photo/a-white-rice-on-a-wooden-spoons-7421198/",
  "whole-wheat-atta":
    "https://www.pexels.com/photo/flour-on-wooden-chopping-board-11726089/",
  "sunflower-oil":
    "https://www.pexels.com/photo/crop-unrecognizable-chef-pouring-oil-in-frying-pan-4910221/",
  "assam-tea":
    "https://www.pexels.com/photo/dry-tea-leaves-in-the-bowl-beside-the-tea-strainer-9025660/",
  "digestive-biscuits":
    "https://www.pexels.com/photo/biscuits-in-box-317969/",
};

function formatKb(bytes) {
  return (bytes / 1024).toFixed(1);
}

function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

await mkdir(outputDirectory, { recursive: true });

const rows = [];
const imageSizes = {};

for (const product of products) {
  const originalPath = join(originalDirectory, `${product.id}.jpg`);
  const originalMetadata = await sharp(originalPath).metadata();
  if (
    originalMetadata.format !== "jpeg" ||
    !originalMetadata.width ||
    !originalMetadata.height ||
    originalMetadata.width < 1200 ||
    originalMetadata.width <= originalMetadata.height
  ) {
    throw new Error(
      `${product.id}: original must be a landscape JPEG at least 1200px wide`,
    );
  }

  const hdPath = join(outputDirectory, `${product.id}-hd.jpg`);
  const litePath = join(outputDirectory, `${product.id}-lite.jpg`);
  await sharp(originalPath)
    .resize({ width: 800, withoutEnlargement: true })
    .jpeg({ quality: 75, progressive: true })
    .toFile(hdPath);
  await sharp(originalPath)
    .resize({ width: 200, withoutEnlargement: true })
    .jpeg({ quality: 50, progressive: true })
    .toFile(litePath);

  const [hdFile, liteFile, originalFile] = await Promise.all([
    stat(hdPath),
    stat(litePath),
    stat(originalPath),
  ]);
  if (hdFile.size >= 200 * 1024 || liteFile.size >= 15 * 1024) {
    throw new Error(
      `${product.id}: output exceeds size limit (HD ${hdFile.size}, lite ${liteFile.size})`,
    );
  }

  rows.push({
    id: product.id,
    name: product.name,
    source: photoSources[product.id],
    width: originalMetadata.width,
    height: originalMetadata.height,
    originalBytes: originalFile.size,
    hdBytes: hdFile.size,
    liteBytes: liteFile.size,
  });
  imageSizes[product.id] = {
    hd: hdFile.size,
    lite: liteFile.size,
  };
}

await writeFile(
  join(projectDirectory, "data", "image-sizes.json"),
  `${JSON.stringify(imageSizes, null, 2)}\n`,
  "utf8",
);

await mkdir(reportDirectory, { recursive: true });
const reportRows = rows
  .map(
    (row) => `<tr>
      <td><img src="../public/products/${row.id}-hd.jpg" alt="${escapeHtml(row.name)}" width="160"><br>${escapeHtml(row.name)}</td>
      <td><a href="${row.source}" target="_blank" rel="noreferrer">Photo source</a></td>
      <td>${formatKb(row.hdBytes)} KB</td>
      <td>${formatKb(row.liteBytes)} KB</td>
    </tr>`,
  )
  .join("\n");
await writeFile(
  join(reportDirectory, "photo-check.html"),
  `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>PulseCart product photo check</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem;color:#172033}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccd3df;padding:.75rem;text-align:left}img{object-fit:cover}a{overflow-wrap:anywhere}</style></head>
<body><h1>PulseCart product photo check</h1><table>
<thead><tr><th>Product photo</th><th>Source</th><th>HD size</th><th>Lite size</th></tr></thead>
<tbody>${reportRows}</tbody></table></body></html>
`,
  "utf8",
);

console.log("Product | Source | Original px | HD KB | Lite KB");
for (const row of rows) {
  console.log(
    `${row.id} | ${row.source} | ${row.width}x${row.height} | ${formatKb(row.hdBytes)} | ${formatKb(row.liteBytes)}`,
  );
}
const totals = rows.reduce(
  (sum, row) => ({
    originalBytes: sum.originalBytes + row.originalBytes,
    hdBytes: sum.hdBytes + row.hdBytes,
    liteBytes: sum.liteBytes + row.liteBytes,
  }),
  { originalBytes: 0, hdBytes: 0, liteBytes: 0 },
);
console.log(
  `TOTAL | ${rows.length} photos | originals ${formatKb(totals.originalBytes)} KB | HD ${formatKb(totals.hdBytes)} KB | lite ${formatKb(totals.liteBytes)} KB`,
);
console.log("Wrote data/image-sizes.json");
console.log("Wrote reports/photo-check.html");
