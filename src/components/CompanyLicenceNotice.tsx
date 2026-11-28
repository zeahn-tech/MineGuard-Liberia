// Container for the company administrator's licence notice (migration 0067). Renders nothing for anyone else.
import { CompanyLicenceNoticeView } from "@/components/CompanyLicenceNoticeView";
import { api } from "@/lib/backend";
import { useQuery } from "@/lib/backend-react";

export default function CompanyLicenceNotice({ variant }: { variant: "banner" | "card" }) {
  const status = useQuery(api.workforce.companyLicenceStatus);
  return <CompanyLicenceNoticeView status={status} variant={variant} />;
}
