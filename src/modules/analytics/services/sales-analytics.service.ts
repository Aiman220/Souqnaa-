import { Prisma } from '@prisma/client';
import { prisma } from '../../../database/prisma';
import {
  DateRange,
  TimeSeriesPoint,
  SalesBreakdownItem,
} from '../types/analytics.types';
import { TaxMath } from '../../tax/tax.math';
import { RefundMetricsService } from './refund-metrics.service';

export class SalesAnalyticsService {
  /**
   * Generates chronological time series aggregation (daily points) for sales charts.
   */
  public static async getTimeSeries(
    range: DateRange,
    sellerId?: string
  ): Promise<TimeSeriesPoint[]> {
    const where: any = {
      createdAt: { gte: range.startDate, lte: range.endDate },
    };
    if (sellerId) {
      where.sellerId = sellerId;
    }

    const sellerOrders = await prisma.sellerOrder.findMany({
      where,
      select: {
        createdAt: true,
        subtotal: true,
        sellerPayout: true,
        commissionAmount: true,
        taxAmount: true,
        items: { select: { quantity: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    const dayMap = new Map<string, {
      grossSales: Prisma.Decimal;
      netSales: Prisma.Decimal;
      ordersCount: number;
      unitsSold: number;
      commission: Prisma.Decimal;
      tax: Prisma.Decimal;
      refunds: Prisma.Decimal;
      cancelledAmount: Prisma.Decimal;
    }>();

    // Initialize all days in the range so the chart has continuous points
    const currentIter = new Date(range.startDate);
    while (currentIter <= range.endDate) {
      const dateKey = currentIter.toISOString().split('T')[0];
      dayMap.set(dateKey, {
        grossSales: new Prisma.Decimal(0),
        netSales: new Prisma.Decimal(0),
        ordersCount: 0,
        unitsSold: 0,
        commission: new Prisma.Decimal(0),
        tax: new Prisma.Decimal(0),
        refunds: new Prisma.Decimal(0),
        cancelledAmount: new Prisma.Decimal(0),
      });
      currentIter.setDate(currentIter.getDate() + 1);
    }

    for (const order of sellerOrders) {
      const dateKey = order.createdAt.toISOString().split('T')[0];
      const entry = dayMap.get(dateKey) || {
        grossSales: new Prisma.Decimal(0),
        netSales: new Prisma.Decimal(0),
        ordersCount: 0,
        unitsSold: 0,
        commission: new Prisma.Decimal(0),
        tax: new Prisma.Decimal(0),
        refunds: new Prisma.Decimal(0),
        cancelledAmount: new Prisma.Decimal(0),
      };

      entry.commission = TaxMath.addExact(entry.commission, order.commissionAmount);
      entry.tax = TaxMath.addExact(entry.tax, order.taxAmount);
      if (sellerId) {
        entry.grossSales = TaxMath.addExact(entry.grossSales, order.subtotal);
        entry.netSales = TaxMath.addExact(entry.netSales, order.sellerPayout);
        entry.ordersCount += 1;
        entry.unitsSold += order.items.reduce((sum, item) => sum + (item.quantity || 0), 0);
      } else {
        entry.unitsSold += order.items.reduce((sum, item) => sum + (item.quantity || 0), 0);
      }

      dayMap.set(dateKey, entry);
    }

    if (!sellerId) {
      const platformOrders = await prisma.order.findMany({
        where: { createdAt: { gte: range.startDate, lte: range.endDate } },
        select: { id: true, createdAt: true, total: true, status: true },
        orderBy: { createdAt: 'asc' },
      });
      const cancelledParentOrders = new Map<string, { dateKey: string; total: Prisma.Decimal }>();
      for (const order of platformOrders) {
        const dateKey = order.createdAt.toISOString().slice(0, 10);
        const entry = dayMap.get(dateKey);
        if (!entry) continue;
        entry.grossSales = TaxMath.addExact(entry.grossSales, order.total);
        entry.ordersCount += 1;
        if (String(order.status).includes('CANCEL') || order.status === 'REJECTED_BY_SELLER') {
          cancelledParentOrders.set(order.id, { dateKey, total: TaxMath.toDecimal(order.total) });
        }
      }

      const cancelledSellerOrders = await prisma.sellerOrder.findMany({
        where: {
          status: { in: ['CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_SELLER', 'REJECTED_BY_SELLER', 'CANCELLED_BY_ADMIN'] },
          createdAt: { gte: range.startDate, lte: range.endDate },
        },
        select: {
          orderId: true,
          createdAt: true,
          subtotal: true,
          customerDeliveryCharge: true,
          deliveryFee: true,
          taxAmount: true,
          voucherDiscountAmount: true,
        },
      });
      const ordersWithCancelledSellerOrders = new Set<string>();
      for (const order of cancelledSellerOrders) {
        if (cancelledParentOrders.has(order.orderId)) continue;
        const entry = dayMap.get(order.createdAt.toISOString().slice(0, 10));
        if (!entry) continue;
        const amount = TaxMath.nonNegativeExact(
          TaxMath.subtractExact(
            TaxMath.addExact(
              TaxMath.addExact(order.subtotal, order.customerDeliveryCharge ?? order.deliveryFee ?? 0),
              order.taxAmount ?? 0
            ),
            order.voucherDiscountAmount ?? 0
          )
        );
        entry.cancelledAmount = TaxMath.addExact(entry.cancelledAmount, amount);
        ordersWithCancelledSellerOrders.add(order.orderId);
      }
      for (const [orderId, cancelled] of cancelledParentOrders) {
        if (ordersWithCancelledSellerOrders.has(orderId)) continue;
        const entry = dayMap.get(cancelled.dateKey);
        if (entry) entry.cancelledAmount = TaxMath.addExact(entry.cancelledAmount, cancelled.total);
      }
    } else {
      const cancelledSellerOrders = await prisma.sellerOrder.findMany({
        where: {
          sellerId,
          status: { in: ['CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_SELLER', 'REJECTED_BY_SELLER', 'CANCELLED_BY_ADMIN'] },
          createdAt: { gte: range.startDate, lte: range.endDate },
        },
        select: {
          createdAt: true,
          subtotal: true,
          customerDeliveryCharge: true,
          deliveryFee: true,
          taxAmount: true,
          voucherDiscountAmount: true,
        },
      });
      for (const order of cancelledSellerOrders) {
        const entry = dayMap.get(order.createdAt.toISOString().slice(0, 10));
        if (!entry) continue;
        const amount = TaxMath.nonNegativeExact(
          TaxMath.subtractExact(
            TaxMath.addExact(
              TaxMath.addExact(order.subtotal, order.customerDeliveryCharge ?? order.deliveryFee ?? 0),
              order.taxAmount ?? 0
            ),
            order.voucherDiscountAmount ?? 0
          )
        );
        entry.cancelledAmount = TaxMath.addExact(entry.cancelledAmount, amount);
      }
    }


    const refundsByDay = await RefundMetricsService.getCompletedRefundAmountsByDay({
      startDate: range.startDate,
      endDate: range.endDate,
      sellerId,
    });
    for (const [date, entry] of dayMap.entries()) {
      entry.refunds = refundsByDay.get(date) ?? new Prisma.Decimal(0);
      entry.netSales = TaxMath.subtractExact(entry.grossSales, entry.refunds);
      dayMap.set(date, entry);
    }

    return Array.from(dayMap.entries()).map(([date, d]) => ({
      date,
      timestamp: new Date(date).toISOString(),
      grossSales: TaxMath.toNumber(d.grossSales),
      grossSalesExact: d.grossSales.toFixed(2),
      netSales: TaxMath.toNumber(d.netSales),
      netSalesExact: d.netSales.toFixed(2),
      ordersCount: d.ordersCount,
      unitsSold: d.unitsSold,
      aov: d.ordersCount > 0 ? TaxMath.divide(d.grossSales, d.ordersCount) : 0,
      commission: TaxMath.toNumber(d.commission),
      commissionExact: d.commission.toFixed(2),
      tax: TaxMath.toNumber(d.tax),
      taxExact: d.tax.toFixed(2),
      refunds: TaxMath.toNumber(d.refunds),
      refundsExact: d.refunds.toFixed(2),
      cancelledAmount: TaxMath.toNumber(d.cancelledAmount),
      cancelledAmountExact: d.cancelledAmount.toFixed(2),
    }));
  }

  /**
   * Calculates multidimensional sales breakdown by Category, Product, Store, Status, Payment Method, Delivery Method.
   */
  public static async getSalesBreakdown(
    groupBy: 'category' | 'product' | 'store' | 'orderStatus' | 'paymentMethod' | 'deliveryMethod',
    range: DateRange,
    sellerId?: string
  ): Promise<SalesBreakdownItem[]> {
    const where: any = {
      createdAt: { gte: range.startDate, lte: range.endDate },
    };
    if (sellerId) {
      where.sellerId = sellerId;
    }

    // Breakdown by Category
    if (groupBy === 'category') {
      const items = await prisma.orderItem.findMany({
        where: {
          sellerOrder: where,
        },
        select: {
          totalPrice: true,
          quantity: true,
          taxAmount: true,
          discountAmount: true,
          product: {
            select: {
              categoryId: true,
              category: { select: { id: true, nameAr: true, nameEn: true } },
            },
          },
          sellerOrder: { select: { commissionAmount: true, subtotal: true } },
        },
      });

      const catMap = new Map<string, {
        nameAr: string;
        nameEn: string;
        gross: Prisma.Decimal;
        discount: Prisma.Decimal;
        tax: Prisma.Decimal;
        commission: Prisma.Decimal;
        units: number;
        orders: number;
      }>();

      let totalGrossAll = new Prisma.Decimal(0);
      for (const item of items) {
        const cat = item.product?.category;
        const catId = cat?.id || 'uncategorized';
        const nameAr = cat?.nameAr || cat?.nameEn || 'غير مصنف';
        const nameEn = cat?.nameEn || cat?.nameAr || 'Uncategorized';

        const gross = TaxMath.toDecimal(item.totalPrice);
        const discount = TaxMath.toDecimal(item.discountAmount);
        const tax = TaxMath.toDecimal(item.taxAmount);
        const orderSubtotal = TaxMath.toDecimal(item.sellerOrder?.subtotal);
        const comm = orderSubtotal.gt(0)
          ? TaxMath.multiplyExact(
              TaxMath.divideExact(gross, orderSubtotal, 6),
              TaxMath.toDecimal(item.sellerOrder?.commissionAmount)
            )
          : TaxMath.multiplyExact(gross, 0.10);

        totalGrossAll = TaxMath.addExact(totalGrossAll, gross);

        const current = catMap.get(catId) || {
          nameAr,
          nameEn,
          gross: new Prisma.Decimal(0),
          discount: new Prisma.Decimal(0),
          tax: new Prisma.Decimal(0),
          commission: new Prisma.Decimal(0),
          units: 0,
          orders: 0,
        };

        current.gross = TaxMath.addExact(current.gross, gross);
        current.discount = TaxMath.addExact(current.discount, discount);
        current.tax = TaxMath.addExact(current.tax, tax);
        current.commission = TaxMath.addExact(current.commission, comm);
        current.units += item.quantity || 0;
        current.orders += 1;

        catMap.set(catId, current);
      }

      return Array.from(catMap.entries()).map(([key, v]) => ({
        key,
        nameAr: v.nameAr,
        nameEn: v.nameEn,
        grossSales: TaxMath.toNumber(v.gross),
        discount: TaxMath.toNumber(v.discount),
        refund: 0,
        tax: TaxMath.toNumber(v.tax),
        commission: TaxMath.toNumber(v.commission),
        fees: 0,
        netSellerAmount: TaxMath.subtract(TaxMath.subtractExact(v.gross, v.commission), v.discount),
        ordersCount: v.orders,
        unitsSold: v.units,
        percentageOfTotal: totalGrossAll.gt(0) ? TaxMath.multiply(TaxMath.divideExact(v.gross, totalGrossAll, 6), 100) : 0,
      })).sort((a, b) => b.grossSales - a.grossSales);
    }

    // Breakdown by Order Status
    if (groupBy === 'orderStatus') {
      const orders = await prisma.sellerOrder.findMany({
        where,
        select: {
          status: true,
          subtotal: true,
          commissionAmount: true,
          taxAmount: true,
          sellerPayout: true,
          items: { select: { quantity: true } },
        },
      });

      const statusMap = new Map<string, {
        gross: Prisma.Decimal;
        commission: Prisma.Decimal;
        tax: Prisma.Decimal;
        net: Prisma.Decimal;
        orders: number;
        units: number;
      }>();

      let totalGross = new Prisma.Decimal(0);
      for (const o of orders) {
        const st = String(o.status);
        totalGross = TaxMath.addExact(totalGross, o.subtotal);
        const current = statusMap.get(st) || {
          gross: new Prisma.Decimal(0),
          commission: new Prisma.Decimal(0),
          tax: new Prisma.Decimal(0),
          net: new Prisma.Decimal(0),
          orders: 0,
          units: 0,
        };
        current.gross = TaxMath.addExact(current.gross, o.subtotal);
        current.commission = TaxMath.addExact(current.commission, o.commissionAmount);
        current.tax = TaxMath.addExact(current.tax, o.taxAmount);
        current.net = TaxMath.addExact(current.net, o.sellerPayout);
        current.orders += 1;
        const itemsList = o.items || [];
        current.units += itemsList.reduce((s, it) => s + (it.quantity || 0), 0);
        statusMap.set(st, current);
      }

      return Array.from(statusMap.entries()).map(([key, v]) => ({
        key,
        nameAr: getStatusLabelAr(key),
        nameEn: key,
        grossSales: TaxMath.toNumber(v.gross),
        discount: 0,
        refund: 0,
        tax: TaxMath.toNumber(v.tax),
        commission: TaxMath.toNumber(v.commission),
        fees: 0,
        netSellerAmount: TaxMath.toNumber(v.net),
        ordersCount: v.orders,
        unitsSold: v.units,
        percentageOfTotal: totalGross.gt(0) ? TaxMath.multiply(TaxMath.divideExact(v.gross, totalGross, 6), 100) : 0,
      })).sort((a, b) => b.ordersCount - a.ordersCount);
    }

    // Breakdown by Payment Method
    if (groupBy === 'paymentMethod') {
      const orders = await prisma.sellerOrder.findMany({
        where,
        select: {
          subtotal: true,
          commissionAmount: true,
          taxAmount: true,
          sellerPayout: true,
          order: { select: { payment: { select: { method: true } } } },
          items: { select: { quantity: true } },
        },
      });

      const pmMap = new Map<string, {
        gross: Prisma.Decimal;
        commission: Prisma.Decimal;
        tax: Prisma.Decimal;
        net: Prisma.Decimal;
        orders: number;
        units: number;
      }>();

      let totalGross = new Prisma.Decimal(0);
      for (const o of orders) {
        const method = String(o.order?.payment?.method || 'CASH_ON_DELIVERY');
        totalGross = TaxMath.addExact(totalGross, o.subtotal);
        const cur = pmMap.get(method) || {
          gross: new Prisma.Decimal(0),
          commission: new Prisma.Decimal(0),
          tax: new Prisma.Decimal(0),
          net: new Prisma.Decimal(0),
          orders: 0,
          units: 0,
        };
        cur.gross = TaxMath.addExact(cur.gross, o.subtotal);
        cur.commission = TaxMath.addExact(cur.commission, o.commissionAmount);
        cur.tax = TaxMath.addExact(cur.tax, o.taxAmount);
        cur.net = TaxMath.addExact(cur.net, o.sellerPayout);
        cur.orders += 1;
        const itemsList = o.items || [];
        cur.units += itemsList.reduce((s, it) => s + (it.quantity || 0), 0);
        pmMap.set(method, cur);
      }

      return Array.from(pmMap.entries()).map(([key, v]) => ({
        key,
        nameAr: getPaymentMethodLabelAr(key),
        nameEn: key,
        grossSales: TaxMath.toNumber(v.gross),
        discount: 0,
        refund: 0,
        tax: TaxMath.toNumber(v.tax),
        commission: TaxMath.toNumber(v.commission),
        fees: 0,
        netSellerAmount: TaxMath.toNumber(v.net),
        ordersCount: v.orders,
        unitsSold: v.units,
        percentageOfTotal: totalGross.gt(0) ? TaxMath.multiply(TaxMath.divideExact(v.gross, totalGross, 6), 100) : 0,
      })).sort((a, b) => b.grossSales - a.grossSales);
    }

    // Default breakdown by Store
    const orders = await prisma.sellerOrder.findMany({
      where,
      select: {
        sellerId: true,
        subtotal: true,
        commissionAmount: true,
        taxAmount: true,
        sellerPayout: true,
        seller: {
          select: {
            stores: { select: { id: true, name: true } },
          },
        },
        items: { select: { quantity: true } },
      },
    });

    const storeMap = new Map<string, {
      nameAr: string;
      nameEn: string;
      gross: Prisma.Decimal;
      commission: Prisma.Decimal;
      tax: Prisma.Decimal;
      net: Prisma.Decimal;
      orders: number;
      units: number;
    }>();

    let totalGross = new Prisma.Decimal(0);
    for (const o of orders) {
      const store = o.seller?.stores?.[0];
      const storeId = store?.id || o.sellerId;
      const nameAr = store?.name || 'متجر غير معروف';
      const nameEn = store?.name || 'Unknown Store';

      totalGross = TaxMath.addExact(totalGross, o.subtotal);
      const cur = storeMap.get(storeId) || {
        nameAr,
        nameEn,
        gross: new Prisma.Decimal(0),
        commission: new Prisma.Decimal(0),
        tax: new Prisma.Decimal(0),
        net: new Prisma.Decimal(0),
        orders: 0,
        units: 0,
      };

      cur.gross = TaxMath.addExact(cur.gross, o.subtotal);
      cur.commission = TaxMath.addExact(cur.commission, o.commissionAmount);
      cur.tax = TaxMath.addExact(cur.tax, o.taxAmount);
      cur.net = TaxMath.addExact(cur.net, o.sellerPayout);
      cur.orders += 1;
      const itemsList = o.items || [];
      cur.units += itemsList.reduce((s, it) => s + (it.quantity || 0), 0);
      storeMap.set(storeId, cur);
    }

    return Array.from(storeMap.entries()).map(([key, v]) => ({
      key,
      nameAr: v.nameAr,
      nameEn: v.nameEn,
      grossSales: TaxMath.toNumber(v.gross),
      discount: 0,
      refund: 0,
      tax: TaxMath.toNumber(v.tax),
      commission: TaxMath.toNumber(v.commission),
      fees: 0,
      netSellerAmount: TaxMath.toNumber(v.net),
      ordersCount: v.orders,
      unitsSold: v.units,
      percentageOfTotal: totalGross.gt(0) ? TaxMath.multiply(TaxMath.divideExact(v.gross, totalGross, 6), 100) : 0,
    })).sort((a, b) => b.grossSales - a.grossSales);
  }
}

function getStatusLabelAr(status: string): string {
  const map: Record<string, string> = {
    PENDING: 'قيد الانتظار',
    CONFIRMED: 'مؤكد',
    PROCESSING: 'قيد التجهيز',
    READY_TO_SHIP: 'جاهز للشحن',
    SHIPPED: 'تم الشحن',
    DELIVERED: 'تم التوصيل بنجاح',
    CANCELLED_BY_CUSTOMER: 'ملغي من العميل',
    CANCELLED_BY_SELLER: 'ملغي من البائع',
    REJECTED_BY_SELLER: 'مرفوض من البائع',
    CANCELLED_BY_ADMIN: 'ملغي من الإدارة',
    RETURNED: 'مرتجع',
    REFUNDED: 'مسترد',
  };
  return map[status] || status;
}

function getPaymentMethodLabelAr(method: string): string {
  const map: Record<string, string> = {
    CASH_ON_DELIVERY: 'الدفع عند الاستلام (COD)',
    WALLET: 'محفظة سوقناا',
    YEMENI_WALLET: 'محفظة إلكترونية يمنية',
    KURAIMI: 'الكريمي إم فلوس',
    CASHPAY: 'كاش باي',
    ONECASH: 'ون كاش',
    JAWALI: 'جوالي',
    JAIB: 'جيب',
    DAFAA: 'محفظة دفع',
    CREDIT_CARD: 'بطاقة بنكية',
    MADA: 'مدى',
    APPLE_PAY: 'Apple Pay',
  };
  return map[method] || method;
}
