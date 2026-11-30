// 콘텐츠 생성에서 켠 댓글 · DM 자동화 — 발행 등록(createPublishJobsAction)이 부른다.
//   checkWizardAutomations   발행 작업을 만들기 전에 설정 · 상품을 검사한다 (틀리면 발행도 등록하지 않는다)
//   createWaitingAutomations 발행 작업을 만든 직후, 워커를 깨우기 전에 "발행 기다림"(WAITING)으로 만든다.
//                            바로 올리기여도 워커보다 먼저 들어가서, 발행 성공 때 lib/post-publish.ts가 시작한다.
// 발행 작업은 이미 만들어진 뒤라 여기서 실패해도 발행은 되돌리지 않는다(실패 내용만 돌려준다).
import { z } from "zod";
import { decryptToken } from "@/lib/crypto";
import { subscribeAccountWebhooks } from "@/lib/platforms/instagram-messages";
import type { createServiceClient } from "@/lib/supabase/service";
import type { Json } from "@/types/database";
import { configSchema, normalizeForPlatform, validateConfig, type AutomationConfig, type AutomationPlatform } from "./config";
import { loadProduct, syncButtonLinks, type ProductInfo } from "./server";

type Service = ReturnType<typeof createServiceClient>;

export const wizardAutomationSchema = z.object({
  config: configSchema,
  productId: z.string().uuid().nullable(),
});
export type WizardAutomationInput = z.infer<typeof wizardAutomationSchema>;

export interface CheckedWizardAutomation {
  platform: AutomationPlatform;
  config: AutomationConfig;
  product: ProductInfo | null;
}

export async function checkWizardAutomations(
  service: Service,
  items: Record<string, WizardAutomationInput>,
  accounts: Array<{ id: string; platform: string; display_name?: string | null }>,
): Promise<{ ok: true; checked: Map<string, CheckedWizardAutomation> } | { ok: false; error: string }> {
  const checked = new Map<string, CheckedWizardAutomation>();
  for (const [accountId, item] of Object.entries(items)) {
    const account = accounts.find((a) => a.id === accountId);
    // 1단계에서 뺀 계정의 설정은 쓰지 않는다
    if (!account) continue;
    const name = account.display_name
      ? account.platform === "INSTAGRAM"
        ? `@${account.display_name.replace(/^@/, "")}`
        : account.display_name
      : "계정";
    if (!["INSTAGRAM", "YOUTUBE", "TIKTOK"].includes(account.platform)) {
      return { ok: false, error: `${name}: 댓글 · DM 자동화는 인스타그램 · 유튜브 · 틱톡 계정만 켤 수 있어요.` };
    }
    const platform = account.platform as AutomationPlatform;
    const config = normalizeForPlatform(item.config, platform);
    const product = await loadProduct(service, item.productId);
    if (item.productId && !product) return { ok: false, error: `${name}: 자동화에 연결한 상품을 찾을 수 없어요. 설정에서 다시 골라 주세요.` };
    const errors = validateConfig(config, { platform, product });
    const first = Object.values(errors)[0];
    if (first) return { ok: false, error: `${name} 댓글 · DM 자동화: ${first}` };
    checked.set(accountId, { platform, config, product });
  }
  return { ok: true, checked };
}

export async function createWaitingAutomations(
  service: Service,
  args: {
    organizationId: string;
    userId: string;
    contentId: string;
    jobs: Array<{ id: string; social_account_id: string }>;
    checked: Map<string, CheckedWizardAutomation>;
  },
): Promise<{ created: number; failed: string[] }> {
  let created = 0;
  const failed: string[] = [];
  const subscribe: string[] = [];
  for (const job of args.jobs) {
    const item = args.checked.get(job.social_account_id);
    if (!item) continue;
    const { data: row, error } = await service
      .from("post_automations")
      .insert({
        organization_id: args.organizationId,
        social_account_id: job.social_account_id,
        platform: item.platform,
        platform_post_id: null,
        publish_job_id: job.id,
        content_id: args.contentId,
        product_id: item.product?.id ?? null,
        source: "WIZARD",
        config: item.config as unknown as Json,
        status: "WAITING",
        first_comment_status: "NONE",
        created_by: args.userId,
      })
      .select("*")
      .single();
    if (error || !row) {
      failed.push(error?.message ?? "저장 실패");
      continue;
    }
    try {
      await syncButtonLinks(service, row, item.config, item.product);
    } catch (err) {
      // 버튼 링크가 없으면 DM 버튼을 만들 수 없다 — 이 설정은 지우고 실패로 알린다
      await service.from("post_automations").update({ deleted_at: new Date().toISOString() }).eq("id", row.id);
      failed.push(err instanceof Error ? err.message : String(err));
      continue;
    }
    created++;
    // 웹훅은 인스타만 — 유튜브는 1분 점검이 댓글을 읽는다
    if (item.platform === "INSTAGRAM") subscribe.push(job.social_account_id);
  }

  // 계정 웹훅 구독 — 이미 돼 있어도 성공한다. 실패해도 자동화는 1분 점검으로 댓글을 확인한다.
  if (subscribe.length) {
    const { data: accounts } = await service
      .from("social_accounts")
      .select("id, access_token_encrypted")
      .in("id", [...new Set(subscribe)]);
    await Promise.allSettled(
      (accounts ?? [])
        .filter((a) => a.access_token_encrypted)
        .map((a) => subscribeAccountWebhooks(decryptToken(a.access_token_encrypted!))),
    );
  }
  return { created, failed };
}
