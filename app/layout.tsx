import type { Metadata } from "next";
import type { ReactNode } from "react";
import { JetBrains_Mono, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";
import { BRAND_NAME } from "@/lib/constants";
import { Providers } from "./providers";
import BackgroundPattern from "@/components/BackgroundPattern";

const plusJakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
  variable: "--font-plus-jakarta",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

const title = `${BRAND_NAME} — Private P2P Escrow on Solana`;
const description =
  `${BRAND_NAME} — Private P2P Escrow on Solana. Non-custodial, escrow-tracked USDC and SOL peer-to-peer payments for WhatsApp and social commerce.`;

export const metadata: Metadata = {
  title: {
    template: `%s | ${BRAND_NAME}`,
    default: title,
  },
  description,
  openGraph: {
    title,
    description,
    siteName: BRAND_NAME,
    type: "website",
    locale: "en_NG",
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
  },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      className={`${plusJakarta.variable} ${jetbrainsMono.variable} h-full antialiased overflow-x-hidden`}
    >
      <body className="min-h-full bg-[#090B0E] text-[#F4F6F8] overflow-x-hidden w-full">
        <BackgroundPattern />
        <div className="relative z-10 flex min-h-screen flex-1 flex-col overflow-x-hidden w-full">
          <Providers>{children}</Providers>
        </div>
      </body>
    </html>
  );
}
