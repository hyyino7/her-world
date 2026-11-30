import type { PetCoreHost } from '../index.js';
import type { HomeBinding } from '../workspace.js';
export declare function usageReport(host: PetCoreHost, scope: HomeBinding, requested: unknown): {
    day: string;
    today: string;
    minDay: string;
    firstDay: null;
    gaps: {
        writeFailed: number;
        unbound: number;
        rebound: number;
    };
    recovery: null;
    issue: string | null;
    groups: {
        entry: "life" | "desktop" | "unknown" | "room" | "review" | "dsh" | "television" | "qq-owner" | "qq-guest" | "qq-nudge" | "wechat-owner" | "wechat-guest" | "chatpet-whisper" | "chatpet-dream" | "maintenance";
        preset: string;
        purpose: string | null;
        label: string;
        calls: number;
        missingUsage: number;
        input: number;
        output: number;
        read: number;
        write: number;
        missingRead: number;
        missingWrite: number;
        priced: number;
        unpriced: number;
        yuan: number;
        partial: boolean;
    }[];
    summary: {
        calls: number;
        missingUsage: number;
        input: number;
        output: number;
        read: number;
        write: number;
        missingRead: number;
        missingWrite: number;
        priced: number;
        unpriced: number;
        yuan: number;
        partial: boolean;
    };
    prices: string[];
};
