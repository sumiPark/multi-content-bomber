// 콘텐츠 생성 댓글 · DM 자동화(0062)의 상태 · 계산.
// 화면은 "상품 · 댓글" 단계(link-step.tsx, 2026-12-03)가 그린다. 계정마다 따로 정하고, 완료를 누르면 발행 작업과 같이
// "발행 기다림"으로 만들어 발행에 성공한 계정에서만 시작한다. 켜지 않으면 콘텐츠만 올라간다.

import { z } from "zod";
import type { ProductView } from "@/components/post-automations/types";
import { configSchema, type AutomationConfig } from "@/lib/post-automations/config";

export interface WizardAutomation {
  config: AutomationConfig;
  product: ProductView | null;
  /** 상품을 따로 고르지 않아 대표 상품(소개하는 상품 맨 위)을 따라가는지 */
  productAuto?: boolean;
}

/** 계정 id → 설정. 없으면 꺼짐. */
export type WizardAutomations = Record<string, WizardAutomation>;

interface BoxAccount {
  id: string;
  platform: "YOUTUBE" | "INSTAGRAM" | "TIKTOK" | "THREADS";
  display_name: string | null;
}

const canAutomate = (a: BoxAccount) => a.platform === "INSTAGRAM" || a.platform === "YOUTUBE" || a.platform === "TIKTOK";

/** 완료 때 보낼 설정 — 지금 고른 인스타 · 유튜브 · 틱톡 계정 것만 */
export function automationTargets(state: WizardAutomations, accounts: BoxAccount[]): Array<[BoxAccount, WizardAutomation]> {
  return accounts.filter((a) => canAutomate(a) && state[a.id]).map((a) => [a, state[a.id]]);
}

const productSchema = z.object({
  id: z.string(),
  name: z.string(),
  url: z.string(),
  soldOut: z.boolean(),
  image: z.string().nullable(),
  shop: z.string().optional(),
  shopProductId: z.number().optional(),
});

/** 임시 저장(draft_state.automations)에서 되살린다 — 모양이 맞지 않는 계정 설정은 버린다(예전 저장분이면 빈 값) */
export function parseAutomations(raw: unknown): WizardAutomations {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: WizardAutomations = {};
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== "object") continue;
    const r = v as Record<string, unknown>;
    const config = configSchema.safeParse(r.config);
    if (!config.success) continue;
    let product: ProductView | null = null;
    if (r.product != null) {
      const p = productSchema.safeParse(r.product);
      if (!p.success) continue;
      product = p.data;
    }
    out[id] = { config: config.data, product, productAuto: r.productAuto === true };
  }
  return out;
}

/** 이 계정들 중 자동화를 켤 수 있는 계정이 있는지 */
export function hasAutomatable(accounts: BoxAccount[]): boolean {
  return accounts.some(canAutomate);
}
