/**
 * #1379 — read-only canonical commercial simulator.
 *
 * Composes the existing resolver/quote readers into one preview for the three
 * commercial models:
 *
 *   - subscription: `quotePlanSubscription` with the configured promotion
 *     policy, tax rate, stacking rule and optional simulated coupon;
 *   - payg: `resolveMeterCharge` including plan allowance, overage, benefit
 *     precedence and published price version;
 *   - hybrid: setup + enabled-time rental for one service identity, its active
 *     prepaid coverage/grant and published prepaid-term offers.
 *
 * Deliberately read-only: it never persists a quote, reserves a coupon, writes
 * a benefit, activates a service or debits a wallet. The canonical mutation
 * paths stay the only places those happen.
 */
import { query, withTenant } from "../../db";
import { readCommercialSettings } from "../runtime";
import {
  readPlanBenefits,
  readServiceTermOffer,
  resolveMeterCharge,
  resolveServiceRentalCharge,
  setupChargeFromContext,
  type MeterChargeContext,
  type PlanBenefitRow,
  type ServiceTermOffer,
} from "../resolver/service";
import type { PrepaidServiceTerm, ServiceTermMonths } from "../resolver/prepaid";
import type { ResolvedCharge } from "../resolver/precedence";
import type { ServiceKind, ServiceIdentity } from "../../service-activation/catalog";
import {
  type PlanQuote,
  type PlanTermMonths,
  type QuoteCoupon,
  type QuoteStackingPolicy,
} from "./plan-quote";
import { quotePlanSubscription, type PlanQuoteError } from "./plan-quote-service";
import { previewCoupon, type CouponPreview } from "./coupon-service";
import {
  readPromotionPolicy,
  termDiscountRateFor,
  type PromotionPolicy,
} from "./promotion-policy";

export interface PlanBenefitPreview {
  benefitId: string;
  inclusion: PlanBenefitRow["inclusion"];
  approved: boolean;
  discountBasisPoints: number;
  chargesTariffWhenIncluded: boolean;
  providerCostPolicy: PlanBenefitRow["providerCostPolicy"];
  policyVersion: number;
  capabilityKey: string;
  serviceKind: string | null;
  serviceKey: string | null;
  meterKey: string | null;
}

export interface WalletImpactPreview {
  requirementRial: number;
  balanceRial: number;
  shortfallRial: number;
}

export interface PlanSimulationResult {
  mode: "plan";
  readOnly: true;
  simulatedAt: string;
  planKey: string;
  termMonths: PlanTermMonths;
  policyVersion: number;
  taxRateBps: number;
  taxRate: number;
  termDiscountRate: number;
  stackingPolicy: QuoteStackingPolicy;
  promotionPolicy: PromotionPolicy;
  couponPreview: CouponPreview | null;
  benefits: PlanBenefitPreview[];
  quote: PlanQuote | null;
  refusal: PlanQuoteError | null;
}

export interface PaygSimulationResult {
  mode: "payg";
  readOnly: true;
  simulatedAt: string;
  businessId: string;
  meterKey: string;
  quantity: number;
  capabilityKey: string;
  planKey: string;
  policyVersion: number;
  allowance: MeterChargeContext["allowance"];
  benefit: PlanBenefitRow | null;
  providerCostPolicy: "pass_through" | "absorbed" | null;
  price: {
    id: string;
    version: number;
    unitAmountRial: number;
    unitSize: number;
    unit: string;
  } | null;
  charge: ResolvedCharge;
  wallet: WalletImpactPreview;
}

export interface ServiceTermOfferPreview {
  termMonths: ServiceTermMonths;
  priceRial: number;
  priceVersion: number;
  offerId: string;
  independentApp: boolean;
  effectiveFrom: string;
}

export interface HybridSimulationResult {
  mode: "hybrid";
  readOnly: true;
  simulatedAt: string;
  businessId: string;
  identity: { kind: ServiceKind; key: string; runtimeInstanceId: string };
  planKey: string;
  policyVersion: number;
  tariff: {
    id: string;
    version: number;
    published: boolean;
    setupMode: "fixed" | "hour_equivalent";
    setupFixedRial: number;
    setupEquivalentHours: number;
    hourlyRateRial: number;
    effectiveFrom: string;
  } | null;
  setupBenefit: PlanBenefitRow | null;
  rentalBenefit: PlanBenefitRow | null;
  activeTerm: PrepaidServiceTerm | null;
  complimentaryGrant: {
    waiveSetup: boolean;
    waiveRental: boolean;
    startsAt: string;
    expiresAt: string | null;
  } | null;
  activationState: string | null;
  setupPaid: boolean;
  setup: ResolvedCharge;
  rental: ResolvedCharge;
  termOffers: ServiceTermOfferPreview[];
  wallet: WalletImpactPreview;
}

export type CommercialSimulationInput =
  | {
      mode: "plan";
      planKey: string;
      termMonths: PlanTermMonths;
      policyVersion?: number;
      coupon?: QuoteCoupon | null;
      /** Live coupon code to validate read-only for `businessId`. */
      couponCode?: string | null;
      businessId?: string;
      now?: Date;
      validityMinutes?: number;
    }
  | {
      mode: "payg";
      businessId: string;
      meterKey: string;
      quantity: number;
      capabilityKey?: string;
      at?: string;
    }
  | {
      mode: "hybrid";
      businessId: string;
      identity: ServiceIdentity;
      seconds: number;
      at?: string;
    };

export type CommercialSimulationResult =
  | PlanSimulationResult
  | PaygSimulationResult
  | HybridSimulationResult;

function clampTaxRateBps(value: unknown): number {
  const bps = Number(value ?? 0);
  if (!Number.isFinite(bps) || bps < 0 || bps > 10_000) return 0;
  return Math.round(bps);
}

function benefitPreview(row: PlanBenefitRow): PlanBenefitPreview {
  return {
    benefitId: row.benefitId,
    inclusion: row.inclusion,
    approved: row.approved,
    discountBasisPoints: row.discountBasisPoints ?? 0,
    chargesTariffWhenIncluded: row.chargesTariffWhenIncluded,
    providerCostPolicy: row.providerCostPolicy,
    policyVersion: row.policyVersion,
    capabilityKey: row.capabilityKey,
    serviceKind: row.serviceKind,
    serviceKey: row.serviceKey,
    meterKey: row.meterKey,
  };
}

async function readWalletBalance(businessId: string): Promise<number> {
  return withTenant(businessId, async () => {
    const { rows } = await query<{ balance_rial: string | null }>(
      `SELECT balance_rial FROM business_wallets WHERE business_id = $1`,
      [businessId],
    );
    return Number(rows[0]?.balance_rial ?? 0);
  });
}

function walletImpact(requirementRial: number, balanceRial: number): WalletImpactPreview {
  const requirement = Math.max(0, Math.floor(requirementRial));
  const balance = Math.max(0, Math.floor(balanceRial));
  return {
    requirementRial: requirement,
    balanceRial: balance,
    shortfallRial: Math.max(0, requirement - balance),
  };
}

function offerPreview(offer: ServiceTermOffer): ServiceTermOfferPreview {
  return {
    termMonths: offer.termMonths,
    priceRial: offer.priceRial,
    priceVersion: offer.priceVersion,
    offerId: offer.id,
    independentApp: offer.independentApp,
    effectiveFrom: offer.effectiveFrom,
  };
}

export async function runCommercialSimulation(
  input: CommercialSimulationInput,
): Promise<CommercialSimulationResult> {
  if (input.mode === "plan") {
    const planKey = input.planKey.trim();
    const now = input.now ?? new Date();
    const policyVersion = Math.max(0, Math.floor(input.policyVersion ?? 0));
    const couponCode = input.couponCode?.trim() ?? "";
    const [promotionPolicy, settings, benefitsMap, couponPreview] = await Promise.all([
      readPromotionPolicy(),
      readCommercialSettings(),
      readPlanBenefits(planKey, policyVersion),
      couponCode && input.businessId
        ? previewCoupon({
            code: couponCode,
            businessId: input.businessId,
            termMonths: input.termMonths,
            now,
          })
        : Promise.resolve(null),
    ]);
    const taxRateBps = clampTaxRateBps(settings.tax_rate_bps);
    const taxRate = taxRateBps / 10_000;
    const termDiscountRate = termDiscountRateFor(promotionPolicy, input.termMonths);
    const coupon = couponPreview ? couponPreview.coupon : input.coupon ?? null;
    const quoted = await quotePlanSubscription({
      planKey,
      termMonths: input.termMonths,
      termDiscountRate,
      taxRate,
      stackingPolicy: promotionPolicy.stackingPolicy,
      coupon,
      now,
      validityMinutes: input.validityMinutes,
    });
    const benefits = [...benefitsMap.values()]
      .map(benefitPreview)
      .sort((a, b) => a.benefitId.localeCompare(b.benefitId));

    return {
      mode: "plan",
      readOnly: true,
      simulatedAt: now.toISOString(),
      planKey,
      termMonths: input.termMonths,
      policyVersion,
      taxRateBps,
      taxRate,
      termDiscountRate,
      stackingPolicy: promotionPolicy.stackingPolicy,
      promotionPolicy,
      couponPreview,
      benefits,
      quote: quoted.ok ? quoted.quote : null,
      refusal: quoted.ok ? null : quoted.error,
    };
  }

  if (input.mode === "payg") {
    const at = input.at ?? new Date().toISOString();
    const [resolved, balance] = await Promise.all([
      resolveMeterCharge({
        businessId: input.businessId,
        meterKey: input.meterKey,
        quantity: input.quantity,
        capabilityKey: input.capabilityKey,
        at,
      }),
      readWalletBalance(input.businessId),
    ]);
    const { context, charge } = resolved;
    return {
      mode: "payg",
      readOnly: true,
      simulatedAt: at,
      businessId: input.businessId,
      meterKey: input.meterKey,
      quantity: input.quantity,
      capabilityKey: context.capabilityKey,
      planKey: context.planKey,
      policyVersion: context.policyVersion,
      allowance: context.allowance,
      benefit: context.benefit,
      providerCostPolicy: context.providerCostPolicy,
      price: context.price
        ? {
            id: context.price.id,
            version: context.price.version,
            unitAmountRial: context.price.unitAmountRial,
            unitSize: context.price.unitSize,
            unit: context.price.unit,
          }
        : null,
      charge,
      wallet: walletImpact(charge.walletRequirementRial, balance),
    };
  }

  const at = input.at ?? new Date().toISOString();
  const identity: ServiceIdentity = {
    ...input.identity,
    runtimeInstanceId: input.identity.runtimeInstanceId ?? "",
  };
  const [rentalResolved, balance, offerList] = await Promise.all([
    resolveServiceRentalCharge({
      businessId: input.businessId,
      identity,
      seconds: input.seconds,
      at,
    }),
    readWalletBalance(input.businessId),
    Promise.all(
      ([1, 3, 12] as const).map((termMonths) =>
        readServiceTermOffer(identity, termMonths, at),
      ),
    ),
  ]);
  const context = rentalResolved.context;
  const setupResolved = {
    context,
    charge: setupChargeFromContext(context, at),
  };
  const termOffers = offerList.filter((offer): offer is ServiceTermOffer => offer != null).map(offerPreview);
  const requirementRial =
    setupResolved.charge.walletRequirementRial + rentalResolved.charge.walletRequirementRial;
  return {
    mode: "hybrid",
    readOnly: true,
    simulatedAt: at,
    businessId: input.businessId,
    identity: {
      kind: identity.kind,
      key: identity.key,
      runtimeInstanceId: identity.runtimeInstanceId ?? "",
    },
    planKey: context.planKey,
    policyVersion: context.policyVersion,
    tariff: context.tariff
      ? {
          id: context.tariff.id,
          version: context.tariff.version,
          published: context.tariff.published,
          setupMode: context.tariff.setupMode,
          setupFixedRial: context.tariff.setupFixedRial,
          setupEquivalentHours: context.tariff.setupEquivalentHours,
          hourlyRateRial: context.tariff.hourlyRateRial,
          effectiveFrom: context.tariff.effectiveFrom,
        }
      : null,
    setupBenefit: context.setupBenefit,
    rentalBenefit: context.rentalBenefit,
    activeTerm: context.activeTerm,
    complimentaryGrant: context.complimentaryGrant
      ? {
          waiveSetup: context.complimentaryGrant.waiveSetup,
          waiveRental: context.complimentaryGrant.waiveRental,
          startsAt: context.complimentaryGrant.startsAt,
          expiresAt: context.complimentaryGrant.expiresAt,
        }
      : null,
    activationState: context.activationState,
    setupPaid: context.setupPaid,
    setup: setupResolved.charge,
    rental: rentalResolved.charge,
    termOffers,
    wallet: walletImpact(requirementRial, balance),
  };
}
