import type { Metadata } from "next";
import { AboutPage } from "@/components/about/about-page";

export const metadata: Metadata = { title: "About | ClearNotice AI", description: "What ClearNotice AI does, the tools inside it, and the developer behind it." };
export default function About() { return <AboutPage />; }
