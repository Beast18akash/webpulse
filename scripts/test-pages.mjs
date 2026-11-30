import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const baseUrl = process.env.BASE_URL ?? "http://localhost:3000";
const products = JSON.parse(
  await readFile(new URL("../data/products.json", import.meta.url), "utf8"),
);

async function getPage(path) {
  return fetch(new URL(path, baseUrl));
}

const homeResponse = await getPage("/");
assert.equal(homeResponse.status, 200, "home page should return 200");
const homeHtml = await homeResponse.text();
for (const product of products) {
  assert.ok(
    homeHtml.includes(product.name),
    `home page should contain ${product.name}`,
  );
}

const productResponse = await getPage("/product/smartphone");
assert.equal(productResponse.status, 200, "known product page should return 200");
assert.ok(
  (await productResponse.text()).includes("Android Smartphone 128GB"),
  "known product page should contain its product name",
);

const missingProductResponse = await getPage("/product/does-not-exist");
assert.equal(missingProductResponse.status, 404, "unknown product should return 404");

const simulatorResponse = await getPage("/simulator");
assert.equal(simulatorResponse.status, 200, "simulator placeholder should return 200");

console.log("Page smoke tests passed: home, product, unknown product, simulator.");
