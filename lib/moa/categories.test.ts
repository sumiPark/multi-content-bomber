import assert from "node:assert/strict";
import test from "node:test";
import { moaPlacement, type MoaLinkProduct } from "@/components/upload/wizard/moa-link-box";
import { pickCategoryGroup } from "./categories";
import type { MoaWizardPage } from "./wizard-pages";

// 카테고리 그룹 (2026-12-16) — 콘텐츠 생성으로 공개하는 상품이 들어갈 그룹 고르기.
// 오늘과일 사과(cuma:200)는 과일(cuma:91) 아래 작은 카테고리다.

const fruit = { id: "g-fruit", title: "과일", categories: ["cuma:91"] };
const food = { id: "g-food", title: "식품", categories: ["cuma:95", "cm:1"] };
const fruitAgain = { id: "g-fruit-2", title: "과일 2", categories: ["cuma:91"] };

test("작은 카테고리 상품도 부모 카테고리를 고른 그룹에 들어간다", () => {
  assert.equal(pickCategoryGroup(["cuma:200", "cuma:91"], [food, fruit])?.id, "g-fruit");
  assert.equal(pickCategoryGroup(["cm:1"], [fruit, food])?.id, "g-food");
});

test("맞는 그룹이 없거나 카테고리를 모르면 그룹 없이(최근 소개한 상품)", () => {
  assert.equal(pickCategoryGroup(["ru:3"], [fruit, food]), null);
  assert.equal(pickCategoryGroup([], [fruit]), null);
  assert.equal(pickCategoryGroup(undefined, [fruit]), null);
  // 같은 번호라도 몰이 다르면 다른 카테고리
  assert.equal(pickCategoryGroup(["cm:91"], [fruit]), null);
});

test("여러 그룹이 같은 카테고리를 고르면 페이지에서 위에 있는 그룹", () => {
  assert.equal(pickCategoryGroup(["cuma:91"], [fruit, fruitAgain])?.id, "g-fruit");
  assert.equal(pickCategoryGroup(["cuma:91"], [fruitAgain, fruit])?.id, "g-fruit-2");
});

const product = (shop: "cuma" | "cm" | "ru", productId: number, categoryKeys?: string[]): MoaLinkProduct => ({
  shop,
  productId,
  name: `상품 ${productId}`,
  image: null,
  price: null,
  statusLabel: "판매 중",
  onSale: true,
  intro: "",
  categoryKeys,
});

test("콘텐츠 생성 미리 보기 — 그룹별 · 최근 소개한 상품 · 카테고리 모름 개수, 들어갈 곳의 꺼 둔 카드", () => {
  const page: MoaWizardPage = {
    pageId: "p",
    slug: "mimi_cart",
    status: "PUBLISHED",
    // 사과 1번은 과일 그룹 안에서 꺼져 있고, 화장품 3번은 최근 소개한 상품에서 꺼져 있다
    offProducts: ["g-fruit/cuma:1", "ru:3", "cuma:2"],
    categoryGroups: [fruit, food],
  };
  const r = moaPlacement(
    [product("cuma", 1, ["cuma:200", "cuma:91"]), product("cuma", 2, ["cuma:91"]), product("ru", 3, ["ru:3"]), product("cm", 4)],
    page,
  );
  assert.deepEqual(r.groups, [{ title: "과일", count: 2 }]);
  assert.equal(r.recent, 1);
  assert.equal(r.unknown, 1);
  // cuma:2는 최근 소개한 상품에서 꺼져 있지만 과일 그룹으로 가니 다시 켜지는 카드가 아니다
  assert.equal(r.off, 2);
});

test("카테고리 그룹이 없는 페이지는 예전처럼 전부 최근 소개한 상품", () => {
  const page: MoaWizardPage = { pageId: "p", slug: "s", status: "PUBLISHED", offProducts: ["cuma:1"], categoryGroups: [] };
  const r = moaPlacement([product("cuma", 1), product("cuma", 2, ["cuma:91"])], page);
  assert.deepEqual(r, { groups: [], recent: 2, unknown: 0, off: 1 });
});
