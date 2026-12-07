import { Suspense } from "react";
import { ChapterView } from "@/components/ChapterView";
import { Loading } from "@/components/ui";

export default function ChapterPage({ params }: PageProps<"/chapters/[slug]">) {
  return <Suspense fallback={<Loading label="Loading chapter" />}>{params.then(({ slug }) => <ChapterView key={slug} slug={slug} />)}</Suspense>;
}
