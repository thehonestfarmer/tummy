import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { getLibrary } from "@/lib/health/foods";
import { getFridge } from "@/lib/health/fridge";
import { Fridge } from "@/components/health/Fridge";

export const dynamic = "force-dynamic";

/** The fridge (healthspec.md §5.10). The list of every food is at /foods. */
export default async function FridgePage() {
  if (!(await getUser())) redirect("/");
  const [library, fridge] = await Promise.all([getLibrary(), getFridge()]);
  return <Fridge fridge={fridge.items} drafts={library.drafts} />;
}
