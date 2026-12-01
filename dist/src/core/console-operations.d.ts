import type { Result } from '../contracts/common.js';
import type { CompanionConfiguration } from './companion-settings.js';
import type { PetCoreHost } from './index.js';
import { type ConsoleCall } from './tables/console.js';
export declare function unwrap<T>(result: Result<T>): T;
export declare function coreConsoleOperations(host: PetCoreHost): {
    operations: {
        recordsPrepareSwap(call: ConsoleCall): import("../memory/records/export-check.js").ExportCheck | Promise<import("../memory/records/export-check.js").ExportCheck>;
        usageLedger(call: ConsoleCall): {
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
                entry: "life" | "desktop" | "unknown" | "room" | "review" | "dsh" | "television" | "chatpet-whisper" | "chatpet-dream" | "maintenance";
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
        foundation(call: ConsoleCall): Promise<import("./workspace.js").CompanionFoundation>;
        self(call: ConsoleCall): Promise<{
            text: string;
            revision: string;
            path: string;
            mode: import("../memory/records/store.js").RecordMode;
            canRestore: boolean;
        }>;
        companion(call: ConsoleCall): Promise<CompanionConfiguration>;
        initialize(call: ConsoleCall): Promise<import("./workspace.js").WorkspaceStatus>;
        profile(call: ConsoleCall): Promise<{
            revision: number;
            text: string;
        }>;
        identity(call: ConsoleCall): Promise<{
            revision: number;
            displayName: string;
            character: string;
        }>;
        quiet(call: ConsoleCall): Promise<import("../contracts/core.js").AttentionPolicy>;
        preferences(call: ConsoleCall): Promise<import("./preferences.js").CorePreferences>;
    };
};
