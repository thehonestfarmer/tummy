import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { getLibrary } from "@/lib/health/foods";
import { LibraryClient } from "@/components/health/LibraryClient";

export const dynamic = "force-dynamic";

/** Every confirmed food, whether or not any of it is in the house. */
export default async function FoodsPage() {
  if (!(await getUser())) redirect("/");
  return <LibraryClient initial={await getLibrary()} />;
}
