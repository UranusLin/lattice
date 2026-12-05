import type { Metadata, Viewport } from "next";
import { Chakra_Petch, Instrument_Sans, Martian_Mono } from "next/font/google";
import type { ReactNode } from "react";
import "./globals.css";

const display = Chakra_Petch({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-display",
  display: "swap",
});
const body = Instrument_Sans({
  subsets: ["latin"],
  variable: "--font-body",
  display: "swap",
  axes: ["wdth"],
});
const mono = Martian_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap",
  axes: ["wdth"],
});

export const metadata: Metadata = {
  title: { default: "Lattice", template: "%s · Lattice" },
  description:
    "A Hedera treasury agent whose decisions are signed with ML-DSA and whose vault needs a post-quantum signature to move money past its limits.",
  icons: { icon: "/lattice.svg" },
};

export const viewport: Viewport = {
  themeColor: "#0b0d10",
  colorScheme: "dark",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable} ${mono.variable}`}>
      <body>
        <a className="skip" href="#main">
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
