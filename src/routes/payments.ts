import { Router, type Request, type Response } from "express";
import { ObjectId } from "mongodb";
import Stripe from "stripe";
import { getDb } from "../db";

const router = Router();

function getStripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set");
  return new Stripe(key);
}

/**
 * POST /api/payments/create-checkout-session
 * Creates a Stripe Checkout Session for a completed booking.
 * Body: { bookingId, customerEmail }
 */
router.post(
  "/create-checkout-session",
  async (req: Request, res: Response) => {
    try {
      const { bookingId, customerEmail } = req.body;

      if (!bookingId || !customerEmail) {
        res.status(400).json({
          success: false,
          message: "bookingId and customerEmail are required.",
        });
        return;
      }

      if (!ObjectId.isValid(bookingId)) {
        res
          .status(400)
          .json({ success: false, message: "Invalid booking ID." });
        return;
      }

      const db = await getDb();
      const booking = await db
        .collection("serviceRequests")
        .findOne({ _id: new ObjectId(bookingId) });

      if (!booking) {
        res
          .status(404)
          .json({ success: false, message: "Booking not found." });
        return;
      }

      if (booking.customerEmail !== customerEmail.trim()) {
        res.status(403).json({
          success: false,
          message: "Only the booking customer can pay.",
        });
        return;
      }

      if (booking.status !== "completed") {
        res.status(400).json({
          success: false,
          message:
            "Payment is only available after the technician completes the task.",
        });
        return;
      }

      if (booking.paymentStatus === "paid") {
        res.status(409).json({
          success: false,
          message: "This booking has already been paid.",
        });
        return;
      }

      const amount = Math.round((Number(booking.basePrice) || 0) * 100); // Stripe expects amount in smallest currency unit (paisa)
      if (amount <= 0) {
        res.status(400).json({
          success: false,
          message: "Booking has no valid price.",
        });
        return;
      }

      const stripe = getStripe();
      const frontendUrl = (
        process.env.FRONTEND_URL || "http://localhost:3000"
      )
        .split(",")[0]
        .trim()
        .replace(/\/+$/, "");

      const session = await stripe.checkout.sessions.create({
        mode: "payment",
        customer_email: customerEmail.trim(),
        line_items: [
          {
            price_data: {
              currency: "bdt",
              product_data: {
                name: booking.serviceTitle || "Repair Service",
                description: `Booking #${bookingId.slice(-6).toUpperCase()}`,
              },
              unit_amount: amount,
            },
            quantity: 1,
          },
        ],
        metadata: {
          bookingId: bookingId,
          customerEmail: customerEmail.trim(),
        },
        success_url: `${frontendUrl}/dashboard?payment=success&bookingId=${bookingId}&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${frontendUrl}/dashboard?payment=cancelled`,
      });

      res.json({ success: true, url: session.url });
    } catch (error) {
      const stripeErr = error as { code?: string; statusCode?: number; message?: string };
      if (stripeErr?.code === "amount_too_small") {
        console.warn(`Stripe checkout skipped (amount_too_small): ${stripeErr.message}`);
        res.status(400).json({
          success: false,
          message:
            "Stripe requires a minimum payment equivalent to $0.50 USD (~৳65 BDT). Please pay with Cash or test with a service priced at ৳65 or more.",
        });
        return;
      }
      console.error("Stripe checkout session error:", error);
      const message =
        error instanceof Error
          ? error.message
          : "Failed to create payment session.";
      res.status(stripeErr?.statusCode || 500).json({
        success: false,
        message,
      });
    }
  },
);

/**
 * POST /api/payments/webhook
 * Stripe Webhook — handles checkout.session.completed events.
 * Must be called with raw body (not JSON-parsed).
 */
router.post(
  "/webhook",
  async (req: Request, res: Response) => {
    const sig = req.headers["stripe-signature"] as string | undefined;
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

    if (!sig || !webhookSecret) {
      res.status(400).json({ success: false, message: "Missing signature or webhook secret." });
      return;
    }

    let event: Stripe.Event;
    try {
      const stripe = getStripe();
      event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);
    } catch (err) {
      console.error("Webhook signature verification failed:", err);
      res.status(400).json({ success: false, message: "Invalid signature." });
      return;
    }

    if (event.type === "checkout.session.completed") {
      const session = event.data.object as Stripe.Checkout.Session;
      const bookingId = session.metadata?.bookingId;

      if (bookingId && ObjectId.isValid(bookingId)) {
        try {
          const db = await getDb();
          const paidAt = new Date();
          await db.collection("serviceRequests").updateOne(
            { _id: new ObjectId(bookingId) },
            {
              $set: {
                paymentStatus: "paid",
                paymentMethod: "stripe",
                stripeSessionId: session.id,
                paidAt,
              },
            },
          );
          await db.collection("payments").updateOne(
            { stripeSessionId: session.id },
            {
              $set: {
                bookingId: new ObjectId(bookingId),
                customerEmail:
                  session.customer_email || session.metadata?.customerEmail || "",
                amount: (session.amount_total || 0) / 100,
                currency: session.currency || "bdt",
                paymentMethod: "stripe",
                paymentStatus: "paid",
                stripeSessionId: session.id,
                stripePaymentIntentId:
                  typeof session.payment_intent === "string"
                    ? session.payment_intent
                    : null,
                paidAt,
              },
            },
            { upsert: true },
          );
          console.log(`✅ Payment confirmed for booking ${bookingId}`);
        } catch (dbErr) {
          console.error("Failed to update booking after Stripe payment:", dbErr);
        }
      }
    }

    res.json({ received: true });
  },
);

/**
 * GET /api/payments/verify/:bookingId
 * Checks whether a booking has been paid via Stripe.
 * Used by the frontend after redirect from Stripe Checkout.
 */
router.get("/verify/:bookingId", async (req: Request, res: Response) => {
  try {
    const bookingId = String(req.params.bookingId);
    const sessionId = String(req.query.session_id || "").trim();
    if (!ObjectId.isValid(bookingId)) {
      res
        .status(400)
        .json({ success: false, message: "Invalid booking ID." });
      return;
    }

    const db = await getDb();
    const booking = await db
      .collection("serviceRequests")
      .findOne({ _id: new ObjectId(bookingId) });

    if (!booking) {
      res
        .status(404)
        .json({ success: false, message: "Booking not found." });
      return;
    }

    // Fallback verification via Stripe API if webhook hasn't fired yet (e.g. local dev)
    if (booking.paymentStatus !== "paid" && sessionId) {
      try {
        const stripe = getStripe();
        const session = await stripe.checkout.sessions.retrieve(sessionId);
        if (
          session.payment_status === "paid" &&
          session.metadata?.bookingId === bookingId
        ) {
          const paidAt = new Date();
          await db.collection("serviceRequests").updateOne(
            { _id: new ObjectId(bookingId) },
            {
              $set: {
                paymentStatus: "paid",
                paymentMethod: "stripe",
                stripeSessionId: session.id,
                paidAt,
              },
            },
          );
          await db.collection("payments").updateOne(
            { stripeSessionId: session.id },
            {
              $set: {
                bookingId: new ObjectId(bookingId),
                customerEmail:
                  session.customer_email ||
                  booking.customerEmail ||
                  "",
                serviceTitle: booking.serviceTitle || "Repair Service",
                amount: (session.amount_total || 0) / 100,
                currency: session.currency || "bdt",
                paymentMethod: "stripe",
                paymentStatus: "paid",
                stripeSessionId: session.id,
                stripePaymentIntentId:
                  typeof session.payment_intent === "string"
                    ? session.payment_intent
                    : null,
                paidAt,
              },
            },
            { upsert: true },
          );
          res.json({
            success: true,
            paymentStatus: "paid",
            paymentMethod: "stripe",
            paidAt,
          });
          return;
        }
      } catch (stripeErr) {
        console.error("Stripe session retrieve error:", stripeErr);
      }
    }

    res.json({
      success: true,
      paymentStatus: booking.paymentStatus,
      paymentMethod: booking.paymentMethod,
      paidAt: booking.paidAt,
    });
  } catch (error) {
    console.error("Payment verification error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to verify payment." });
  }
});

export default router;
