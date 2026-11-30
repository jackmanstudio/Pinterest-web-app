import { notFound } from "next/navigation";
import { BulkKeywords } from "@/components/BulkKeywords";
import { isWorkspaceKind } from "@/lib/types";

export default async function BulkPage({ params }: PageProps<"/w/[kind]/bulk">) {
  const { kind } = await params;
  if (!isWorkspaceKind(kind)) notFound();
  return <BulkKeywords key={kind} kind={kind} />;
}
