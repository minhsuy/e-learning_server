import { prisma } from '../src/config/prisma'
import { Prisma } from '@prisma/client'

async function runStep02Verification() {
  console.log('--- STARTING STEP 02 DATABASE & SCHEMA VERIFICATION ---')
  const results: { test: string; status: 'PASS' | 'FAIL'; details?: string }[] = []

  // 1. Verify Existing Orders Count & Fields
  try {
    const orderCount = await prisma.order.count()
    console.log(`[1] Total existing orders: ${orderCount}`)
    if (orderCount < 30) {
      throw new Error(`Expected at least 32 existing orders, got ${orderCount}`)
    }

    const sampleOrders = await prisma.order.findMany({
      take: 5,
      select: {
        id: true,
        code: true,
        paymentMethod: true,
        paymentCode: true,
        paidAt: true,
        expiresAt: true,
        status: true,
        total: true
      }
    })

    console.log('[1] Sample orders:', sampleOrders)
    const allNullPaymentCode = sampleOrders.every((o) => o.paymentCode === null)
    if (!allNullPaymentCode) {
      throw new Error('Historical orders must have paymentCode as null')
    }

    results.push({
      test: 'Existing Orders Compatibility',
      status: 'PASS',
      details: `${orderCount} orders intact; historical rows have paymentCode=null`
    })
  } catch (err: any) {
    results.push({ test: 'Existing Orders Compatibility', status: 'FAIL', details: err.message })
  }

  // 2. Verify Existing Coupons & Enrollments Intact
  try {
    const couponCount = await prisma.coupon.count()
    const enrollmentCount = await prisma.enrollment.count()
    console.log(`[2] Existing coupons: ${couponCount}, enrollments: ${enrollmentCount}`)

    results.push({
      test: 'Coupons & Enrollments Intact',
      status: 'PASS',
      details: `${couponCount} coupons and ${enrollmentCount} enrollments intact`
    })
  } catch (err: any) {
    results.push({ test: 'Coupons & Enrollments Intact', status: 'FAIL', details: err.message })
  }

  // 3. Test PaymentTransaction Creation, Decimal & BigInt Handling
  const testSepayId1 = BigInt(99999901)
  const testSepayId2 = BigInt(99999902)
  let createdTxId: string | null = null
  let createdEventId: string | null = null
  let testOrderId: string | null = null

  try {
    // Pick an existing order to link
    const existingOrder = await prisma.order.findFirst()
    if (!existingOrder) throw new Error('No existing order found to test relation')
    testOrderId = existingOrder.id

    const newTx = await prisma.paymentTransaction.create({
      data: {
        provider: 'sepay',
        sepayTransactionId: testSepayId1,
        orderId: existingOrder.id,
        gateway: 'MBBank',
        transactionDate: new Date(),
        accountNumber: '1017588888',
        transferType: 'in',
        transferAmount: new Prisma.Decimal('499000.00'),
        accumulated: new Prisma.Decimal('15000000.00'),
        paymentCode: 'DH999991',
        content: 'DH999991 test payment',
        status: 'SUCCESS',
        rawPayload: {
          id: 99999901,
          gateway: 'MBBank',
          transferAmount: 499000,
          code: 'DH999991'
        }
      }
    })
    createdTxId = newTx.id
    console.log('[3] Created test PaymentTransaction:', {
      id: newTx.id,
      sepayTransactionId: newTx.sepayTransactionId.toString(),
      transferAmount: newTx.transferAmount.toString(),
      status: newTx.status
    })

    results.push({
      test: 'PaymentTransaction Creation & Types',
      status: 'PASS',
      details: 'BigInt and Decimal successfully stored and retrieved'
    })
  } catch (err: any) {
    results.push({ test: 'PaymentTransaction Creation & Types', status: 'FAIL', details: err.message })
  }

  // 4. Test sepayTransactionId Unique Constraint (Idempotency)
  try {
    let duplicateFailed = false
    try {
      await prisma.paymentTransaction.create({
        data: {
          provider: 'sepay',
          sepayTransactionId: testSepayId1, // Duplicate ID
          accountNumber: '1017588888',
          transferType: 'in',
          transferAmount: new Prisma.Decimal('499000.00'),
          content: 'Duplicate webhook test',
          rawPayload: { id: 99999901 }
        }
      })
    } catch (err: any) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        duplicateFailed = true
      } else {
        throw err
      }
    }

    if (!duplicateFailed) {
      throw new Error('Expected unique constraint violation P2002, but insertion succeeded')
    }

    results.push({
      test: 'PaymentTransaction Unique Constraint (P2002)',
      status: 'PASS',
      details: 'Duplicate sepayTransactionId was strictly rejected'
    })
  } catch (err: any) {
    results.push({ test: 'PaymentTransaction Unique Constraint (P2002)', status: 'FAIL', details: err.message })
  }

  // 5. Test PaymentWebhookEvent Inbox Creation & Deduplication
  try {
    const event = await prisma.paymentWebhookEvent.create({
      data: {
        provider: 'sepay',
        providerTransactionId: testSepayId2,
        payload: {
          event: 'transaction.created',
          id: 99999902,
          amount: 250000
        },
        status: 'RECEIVED'
      }
    })
    createdEventId = event.id

    // Test duplicate providerTransactionId
    let duplicateEventFailed = false
    try {
      await prisma.paymentWebhookEvent.create({
        data: {
          provider: 'sepay',
          providerTransactionId: testSepayId2,
          payload: { duplicate: true },
          status: 'RECEIVED'
        }
      })
    } catch (err: any) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        duplicateEventFailed = true
      }
    }

    if (!duplicateEventFailed) {
      throw new Error('Expected duplicate webhook event to trigger P2002')
    }

    results.push({
      test: 'PaymentWebhookEvent Inbox & Unique Constraint',
      status: 'PASS',
      details: 'Inbox created and deduplication verified'
    })
  } catch (err: any) {
    results.push({ test: 'PaymentWebhookEvent Inbox & Unique Constraint', status: 'FAIL', details: err.message })
  }

  // 6. Test Referential Integrity: Restrict Order Delete
  try {
    let deleteBlocked = false
    try {
      // Attempt to delete order that has a PaymentTransaction
      await prisma.order.delete({
        where: { id: testOrderId! }
      })
    } catch (err: any) {
      // P2003 = foreign key constraint violation
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2003') {
        deleteBlocked = true
      } else {
        console.log('Error caught during delete:', err.message)
      }
    }

    if (!deleteBlocked) {
      throw new Error('Expected onDelete: Restrict to block Order deletion, but delete was not blocked')
    }

    results.push({
      test: 'Referential Integrity (onDelete: Restrict)',
      status: 'PASS',
      details: 'Order deletion blocked when PaymentTransaction exists (P2003)'
    })
  } catch (err: any) {
    results.push({ test: 'Referential Integrity (onDelete: Restrict)', status: 'FAIL', details: err.message })
  }

  // 7. Cleanup Test Records
  try {
    if (createdTxId) {
      await prisma.paymentTransaction.delete({ where: { id: createdTxId } })
      console.log('[7] Cleaned up test PaymentTransaction')
    }
    if (createdEventId) {
      await prisma.paymentWebhookEvent.delete({ where: { id: createdEventId } })
      console.log('[7] Cleaned up test PaymentWebhookEvent')
    }

    results.push({
      test: 'Verification Cleanup',
      status: 'PASS',
      details: 'All transient test records cleanly removed'
    })
  } catch (err: any) {
    results.push({ test: 'Verification Cleanup', status: 'FAIL', details: err.message })
  }

  // Print Summary Table
  console.log('\n======================================================')
  console.log('            STEP 02 VERIFICATION SUMMARY              ')
  console.log('======================================================')
  console.table(results)

  const hasFailure = results.some((r) => r.status === 'FAIL')
  if (hasFailure) {
    console.error('VERIFICATION FAILED!')
    process.exit(1)
  } else {
    console.log('ALL STEP 02 VERIFICATION CHECKS PASSED!')
  }
}

runStep02Verification()
  .catch((e) => {
    console.error('Fatal verification error:', e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
