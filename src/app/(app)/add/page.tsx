import { redirect } from "next/navigation";

/** Stock up used to live here. Shopping now goes in from the fridge itself (healthspec.md §5.10). */
export default function StockUpPage() {
  redirect("/library");
}
