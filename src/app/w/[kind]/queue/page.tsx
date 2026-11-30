import { notFound } from "next/navigation";
import { PublishingQueue } from "@/components/PublishingQueue";
import { isWorkspaceKind } from "@/lib/types";

export default async function QueuePage({ params }: PageProps<"/w/[kind]/queue">) {
  const { kind } = await params;
  if (!isWorkspaceKind(kind)) notFound();
  return <PublishingQueue key={kind} kind={kind} />;
}
