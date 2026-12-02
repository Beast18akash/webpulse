import products from "../../data/products.json";
import SimulatorArena from "../../components/SimulatorArena";

export default function SimulatorPage() {
  return (
    <main className="min-h-screen bg-[#faf9f7] px-4 py-8 sm:px-6 sm:py-12">
      <div className="mx-auto max-w-7xl">
        <SimulatorArena
          products={products.map(({ id, name, hdImage, liteImage }) => ({
            id,
            name,
            hdImage,
            liteImage,
          }))}
        />
      </div>
    </main>
  );
}
