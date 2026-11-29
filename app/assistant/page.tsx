import type { Metadata } from "next";
import { AiAssistant } from "@/components/workspace/ai-assistant";

export const metadata: Metadata = { title: "AI Assistant | ClearNotice AI", description: "ClearNotice Navigator: ask questions about announcements and documents." };
export default function AssistantPage() { return <AiAssistant />; }
