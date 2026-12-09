import { Suspense } from "react";
import { ProblemBookView } from "@/components/Problems";
import { Loading } from "@/components/ui";

export const metadata = { title: "Problem book" };

export default function ProblemBookPage({ params }: PageProps<"/problems/[slug]">) {
  return <Suspense fallback={<Loading label="Loading problem book" />}>{params.then(({ slug }) => <ProblemBookView key={slug} slug={slug} />)}</Suspense>;
}
