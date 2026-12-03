import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const projectDirectory = fileURLToPath(new URL("..", import.meta.url));
const [products, imageSizes] = await Promise.all([
  readFile(new URL("../data/products.json", import.meta.url), "utf8").then(
    JSON.parse,
  ),
  readFile(new URL("../data/image-sizes.json", import.meta.url), "utf8").then(
    JSON.parse,
  ),
]);

test("the image size manifest matches all generated product image files", async () => {
  assert.deepEqual(
    Object.keys(imageSizes).sort(),
    products.map(({ id }) => id).sort(),
    "manifest should contain exactly the product IDs",
  );

  for (const { id } of products) {
    const sizes = imageSizes[id];
    assert.ok(sizes, `${id} should have image sizes`);

    const [hdFile, liteFile] = await Promise.all([
      stat(join(projectDirectory, "public", "products", `${id}-hd.jpg`)),
      stat(join(projectDirectory, "public", "products", `${id}-lite.jpg`)),
    ]);

    assert.equal(sizes.hd, hdFile.size, `${id} HD size should match disk`);
    assert.equal(sizes.lite, liteFile.size, `${id} lite size should match disk`);
    assert.ok(sizes.lite < sizes.hd, `${id} lite image should be smaller than HD`);
    assert.ok(sizes.hd < 200 * 1024, `${id} HD image should be under 200 KB`);
    assert.ok(sizes.lite < 15 * 1024, `${id} lite image should be under 15 KB`);
  }
});
