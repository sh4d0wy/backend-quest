import { Suspense } from "react";
import { ExerciseView } from "@/components/ExerciseView";
import { Loading } from "@/components/ui";

export default function ExercisePage({ params }: PageProps<"/exercises/[slug]">) {
  return <Suspense fallback={<Loading label="Loading exercise" />}>{params.then(({ slug }) => <ExerciseView slug={slug} />)}</Suspense>;
}
