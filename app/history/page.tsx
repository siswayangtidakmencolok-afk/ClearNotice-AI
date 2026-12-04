import { WorkspaceShell } from "@/components/workspace/workspace-shell";
import { ActivityHistory } from "@/components/workspace/activity-history";

export const metadata = {
  title: "Activity History | ClearNotice AI",
  description: "View your past analyses, conversations, and activities.",
};

export default function HistoryPage() {
  return (
    <WorkspaceShell>
      <ActivityHistory />
    </WorkspaceShell>
  );
}
