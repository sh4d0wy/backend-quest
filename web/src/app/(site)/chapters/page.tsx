import { Suspense } from "react";
import { Curriculum } from "@/components/Curriculum";
import { Loading } from "@/components/ui";

export const metadata = { title: "Curriculum" };

export default function ChaptersPage({ searchParams }: PageProps<"/chapters">) {
  return (
    <Suspense fallback={<Loading />}>
      {searchParams.then(({ subject }) => (
        <Curriculum subject={typeof subject === "string" ? subject : "backend"} />
      ))}
    </Suspense>
  );
}
