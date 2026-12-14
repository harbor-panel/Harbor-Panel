"use client";
import { notFound, useParams } from "next/navigation";
import { isAdminServerSection } from "@/app/_components/admin/server-sections";
import { AdminServerSectionView } from "@/app/_components/admin/server-section-view";

/** /admin/servers/<uuid>/<onderdeel>; "general" heeft zijn eigen adres zonder onderdeel. */
export default function AdminServerSectionPage() {
  const { section } = useParams<{ section: string }>();
  if (!isAdminServerSection(section) || section === "general") notFound();
  return <AdminServerSectionView section={section} />;
}
