import { BackgroundPoll } from "@/components/BackgroundPoll";
import { CartProvider } from "@/components/CartProvider";
import { Navbar } from "@/components/Navbar";
import { NetworkHudBanner } from "@/components/NetworkHudBanner";
import { OfflineQueueRunner } from "@/components/OfflineQueueRunner";
import { ProductGrid } from "@/components/ProductGrid";
import { ResourceManager } from "@/components/ResourceManager";
import { ServiceWorkerRegister } from "@/components/ServiceWorkerRegister";
import { getProducts } from "@/lib/products";

export default function Home() {
  const products = getProducts();

  return (
    <CartProvider>
      <BackgroundPoll />
      <Navbar />
      <NetworkHudBanner />
      <OfflineQueueRunner />
      <ServiceWorkerRegister />
      <ResourceManager />
      <main className="min-h-[calc(100vh-4rem)] bg-[#faf9f7]">
        <ProductGrid products={products} />
      </main>
      <footer className="border-t border-stone-200 bg-white py-6 text-center text-xs text-stone-500">
        PulseCart · Everyday essentials, made simple
      </footer>
    </CartProvider>
  );
}
