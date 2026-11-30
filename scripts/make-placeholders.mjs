import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const projectDirectory = join(scriptDirectory, "..");
const products = JSON.parse(
  await readFile(join(projectDirectory, "data", "products.json"), "utf8"),
);
const outputDirectory = join(projectDirectory, "public", "products");
const colors = ["#4f46e5", "#0891b2", "#db2777", "#ea580c", "#16a34a"];

function escapeXml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function wrapName(name, maxCharacters) {
  const lines = [];
  let line = "";

  for (const word of name.split(/\s+/)) {
    if (line && `${line} ${word}`.length > maxCharacters) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }

  if (line) lines.push(line);
  return lines;
}

function createSvg(product, width, height, color, compact) {
  const fontSize = compact ? 9 : 27;
  const lines = wrapName(product.name, compact ? 22 : 32);
  const lineHeight = fontSize * 1.35;
  const firstLineY = height / 2 + ((lines.length - 1) * lineHeight) / 2;
  const productName = lines
    .map(
      (line, index) =>
        `<tspan x="${width / 2}" dy="${index === 0 ? 0 : lineHeight}">${escapeXml(line)}</tspan>`,
    )
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(product.name)}">
  <rect width="100%" height="100%" fill="${color}"/>
  <circle cx="${width * 0.82}" cy="${height * 0.22}" r="${Math.min(width, height) * 0.16}" fill="#ffffff" fill-opacity="0.16"/>
  <text x="${width / 2}" y="${firstLineY}" fill="#ffffff" font-family="Arial, sans-serif" font-size="${fontSize}" font-weight="600" text-anchor="middle">${productName}</text>
</svg>
`;
}

await mkdir(outputDirectory, { recursive: true });

for (const [index, product] of products.entries()) {
  const color = colors[index % colors.length];
  const hdPath = join(outputDirectory, `${product.id}-hd.svg`);
  const litePath = join(outputDirectory, `${product.id}-lite.svg`);

  await writeFile(hdPath, createSvg(product, 800, 600, color, false), "utf8");
  await writeFile(litePath, createSvg(product, 150, 112, color, true), "utf8");
}

console.log(`Created HD and lite placeholders for ${products.length} products.`);
