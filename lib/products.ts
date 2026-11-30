import productsData from "@/data/products.json";

export type Product = {
  id: string;
  name: string;
  price: number;
  category: string;
  description: string;
  hdImage: string;
  liteImage: string;
};

const products = productsData as Product[];

export function getProducts(): Product[] {
  return products;
}

export function getProduct(id: string): Product | undefined {
  return products.find((product) => product.id === id);
}
