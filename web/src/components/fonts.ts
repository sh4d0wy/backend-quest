import { Chakra_Petch, IBM_Plex_Sans, JetBrains_Mono } from "next/font/google";

// Shared so the Monaco editor can use the real family name (canvas measurement can't resolve CSS vars).
export const display = Chakra_Petch({ variable: "--font-chakra", subsets: ["latin"], weight: ["500", "600", "700"] });
export const sans = IBM_Plex_Sans({ variable: "--font-plex", subsets: ["latin"] });
export const mono = JetBrains_Mono({ variable: "--font-jbmono", subsets: ["latin"] });
