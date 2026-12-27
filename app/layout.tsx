import type { Metadata } from "next";
import { Inter } from "next/font/google";
import "./globals.css";
import { createClient } from "@/lib/supabase/server";
import { AuthProvider } from "@/components/layout/AuthProvider";
import { ActiveProfileProvider } from "@/components/layout/ActiveProfileProvider";
import { ReactionFormProvider } from "@/components/profile/ReactionFormProvider";
import { QueryProvider } from "@/components/providers/QueryProvider";
import { Toaster } from "sonner";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "RxTracker",
  description: "Medication tracking and reminders",
  icons: {
    icon: "/icons/favicon.ico",
    apple: "/icons/icon-192.png",
  },
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  let user = null;
  try {
    const supabase = await createClient();
    const result = await supabase.auth.getUser();
    user = result.data.user;
  } catch {
    // Supabase isn't configured yet (missing/placeholder env vars) — render
    // the app in a signed-out state instead of crashing.
  }

  return (
    <html lang="en" className={`${inter.variable} h-full antialiased`}>
      <head>
        <link
          rel="stylesheet"
          href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.2/css/all.min.css"
        />
      </head>
      <body className="min-h-full flex flex-col bg-brand-bg text-brand-text">
        <QueryProvider>
          <AuthProvider initialUser={user}>
            <ActiveProfileProvider>
              <ReactionFormProvider>{children}</ReactionFormProvider>
              <Toaster richColors position="top-center" />
            </ActiveProfileProvider>
          </AuthProvider>
        </QueryProvider>
      </body>
    </html>
  );
}
