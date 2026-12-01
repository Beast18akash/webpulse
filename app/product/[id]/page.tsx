import { notFound } from "next/navigation";
import Link from "next/link";
import { BackgroundPoll } from "@/components/BackgroundPoll";
import { CartProvider, ProductPurchaseControls } from "@/components/CartProvider";
import { Navbar } from "@/components/Navbar";
import { NetworkHudBanner } from "@/components/NetworkHudBanner";
import { OfflineQueueRunner } from "@/components/OfflineQueueRunner";
import { ProductImage } from "@/components/ProductGrid";
import { ResourceManager } from "@/components/ResourceManager";
import { ServiceWorkerRegister } from "@/components/ServiceWorkerRegister";
import { getProduct, getProducts } from "@/lib/products";

const inr = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

export function generateStaticParams() {
  return getProducts().map((product) => ({ id: product.id }));
}

export default async function ProductPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const product = getProduct(id);
  if (!product) {
    notFound();
  }

  return (
    <CartProvider>
      <BackgroundPoll />
      <Navbar />
      <NetworkHudBanner />
      <OfflineQueueRunner />
      <ServiceWorkerRegister />
      <ResourceManager />
      <main className="min-h-[calc(100vh-4rem)] bg-[#faf9f7] px-4 py-8 sm:px-6 sm:py-12 lg:px-8">
        <div className="mx-auto max-w-6xl">
          <Link
            className="inline-flex min-h-10 items-center gap-2 text-sm font-semibold text-stone-600 hover:text-indigo-700"
            href="/"
          >
            <span aria-hidden="true">←</span> Back to shop
          </Link>
          <div className="mt-5 grid overflow-hidden rounded-3xl border border-stone-200 bg-white shadow-sm md:grid-cols-2">
            <div className="aspect-[4/3] w-full overflow-hidden bg-stone-100">
              <ProductImage
                className="h-full w-full object-cover"
                product={product}
              />
            </div>
            <section className="flex flex-col justify-center p-6 sm:p-9 lg:p-12">
              <p className="text-xs font-bold uppercase tracking-[0.18em] text-indigo-700">
                {product.category}
              </p>
              <h1 className="mt-3 text-3xl font-black tracking-tight text-stone-900 sm:text-4xl">
                {product.name}
              </h1>
              <p className="mt-4 text-2xl font-bold text-stone-900">
                {inr.format(product.price)}
              </p>
              <p className="mt-5 text-sm leading-7 text-stone-600 sm:text-base">
                {product.description}
              </p>
              <ProductPurchaseControls productId={product.id} />
              <p className="mt-5 text-xs leading-5 text-stone-500">
                A practical pick for your home, daily routine, or next little upgrade.
              </p>
            </section>
          </div>
        </div>
      </main>
    </CartProvider>
  );
}
