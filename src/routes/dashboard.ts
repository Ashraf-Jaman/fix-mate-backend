import { Router, type Request, type Response } from "express";
import { ObjectId } from "mongodb";
import { getDb } from "../db";

const router = Router();

/**
 * GET /api/dashboard/customer?email=...
 * Returns booking stats and recent requests for a customer.
 */
router.get("/customer", async (req: Request, res: Response) => {
  try {
    const email = String(req.query.email || "").trim();
    const db = await getDb();

    const query = email ? { customerEmail: email } : {};
    const requests = await db
      .collection("serviceRequests")
      .find(query)
      .sort({ createdAt: -1 })
      .toArray();

    const totalBookings = requests.length;
    const completed = requests.filter((r) => r.status === "completed").length;
    const pending = requests.filter(
      (r) => r.status === "pending" || r.status === "accepted",
    ).length;
    const totalSpent = requests
      .filter((r) => r.paymentStatus === "paid")
      .reduce((sum, r) => sum + (Number(r.basePrice) || 0), 0);

    res.json({
      success: true,
      stats: {
        totalBookings,
        completed,
        pending,
        totalSpent,
      },
      recentBookings: requests,
    });
  } catch (error) {
    console.error("Customer dashboard error:", error);
    res.status(500).json({ success: false, message: "Failed to load customer dashboard." });
  }
});

/**
 * GET /api/dashboard/technician?email=...
 * Returns technician's services, booking requests, and earnings stats.
 */
router.get("/technician", async (req: Request, res: Response) => {
  try {
    const email = String(req.query.email || "").trim();
    const db = await getDb();

    const serviceQuery = email ? { technicianEmail: email } : {};
    const services = await db
      .collection("services")
      .find(serviceQuery)
      .sort({ createdAt: -1 })
      .toArray();

    const requestQuery = email ? { technicianEmail: email } : {};
    const requests = await db
      .collection("serviceRequests")
      .find(requestQuery)
      .sort({ createdAt: -1 })
      .toArray();

    const activeBookings = requests.filter(
      (r) => r.status === "pending" || r.status === "accepted",
    ).length;

    const totalEarnings = requests
      .filter((r) => r.paymentStatus === "paid")
      .reduce((sum, r) => sum + (Number(r.basePrice) || 0), 0);

    res.json({
      success: true,
      stats: {
        totalServices: services.length,
        activeBookings,
        totalEarnings,
      },
      services,
      bookingRequests: requests,
    });
  } catch (error) {
    console.error("Technician dashboard error:", error);
    res.status(500).json({ success: false, message: "Failed to load technician dashboard." });
  }
});

/**
 * GET /api/dashboard/admin
 * Returns platform-wide counts, users, services, and recent bookings for admins.
 */
router.get("/admin", async (_req: Request, res: Response) => {
  try {
    const db = await getDb();

    const [users, services, requests] = await Promise.all([
      db.collection("user").find({}).sort({ createdAt: -1 }).toArray(),
      db.collection("services").find({}).sort({ createdAt: -1 }).toArray(),
      db.collection("serviceRequests").find({}).sort({ createdAt: -1 }).toArray(),
    ]);

    const totalRevenue = requests
      .filter((r) => r.paymentStatus === "paid")
      .reduce((sum, r) => sum + (Number(r.basePrice) || 0), 0);

    res.json({
      success: true,
      stats: {
        totalUsers: users.length,
        totalServices: services.length,
        totalBookings: requests.length,
        totalRevenue,
      },
      users: users.map((u) => ({
        _id: u._id,
        name: u.name,
        email: u.email,
        role: u.role || "customer",
        createdAt: u.createdAt,
      })),
      services,
      recentBookings: requests,
    });
  } catch (error) {
    console.error("Admin dashboard error:", error);
    res.status(500).json({ success: false, message: "Failed to load admin dashboard." });
  }
});

/**
 * PATCH /api/dashboard/requests/:id
 * Updates a booking request status (accepted, rejected, completed).
 */
router.patch("/requests/:id", async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id);
    if (!ObjectId.isValid(id)) {
      res.status(400).json({ success: false, message: "Invalid request ID." });
      return;
    }

    const { status } = req.body;
    const allowed = new Set(["pending", "accepted", "rejected", "completed"]);
    if (!allowed.has(status)) {
      res.status(400).json({ success: false, message: "Invalid status value." });
      return;
    }

    const db = await getDb();
    const result = await db
      .collection("serviceRequests")
      .updateOne({ _id: new ObjectId(id) }, { $set: { status } });

    if (result.matchedCount === 0) {
      res.status(404).json({ success: false, message: "Request not found." });
      return;
    }

    res.json({ success: true, status });
  } catch (error) {
    console.error("Update request status error:", error);
    res.status(500).json({ success: false, message: "Failed to update request." });
  }
});

/**
 * POST /api/dashboard/requests/:id/pay
 * Customer pays for a completed booking using "online" or "cash".
 */
router.post("/requests/:id/pay", async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id);
    if (!ObjectId.isValid(id)) {
      res.status(400).json({ success: false, message: "Invalid booking ID." });
      return;
    }

    const { paymentMethod, customerEmail } = req.body;
    const allowedMethods = new Set(["online", "cash", "stripe"]);
    if (!allowedMethods.has(paymentMethod)) {
      res.status(400).json({
        success: false,
        message: "Payment method must be 'online' or 'cash'.",
      });
      return;
    }

    const db = await getDb();
    const booking = await db
      .collection("serviceRequests")
      .findOne({ _id: new ObjectId(id) });

    if (!booking) {
      res.status(404).json({ success: false, message: "Booking not found." });
      return;
    }

    if (customerEmail && booking.customerEmail && booking.customerEmail !== customerEmail.trim()) {
      res.status(403).json({
        success: false,
        message: "Only the booking customer can make this payment.",
      });
      return;
    }

    if (booking.status !== "completed") {
      res.status(400).json({
        success: false,
        message: "Payment is only available after the technician completes the task.",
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

    const paidAt = new Date();
    await db.collection("serviceRequests").updateOne(
      { _id: new ObjectId(id) },
      {
        $set: {
          paymentStatus: "paid",
          paymentMethod,
          paidAt,
        },
      },
    );

    res.json({
      success: true,
      paymentStatus: "paid",
      paymentMethod,
      paidAt,
    });
  } catch (error) {
    console.error("Payment error:", error);
    res.status(500).json({ success: false, message: "Failed to process payment." });
  }
});

/**
 * PATCH /api/dashboard/services/:id/approval
 * Updates a service's approvalStatus (approved, rejected, pending).
 */
router.patch("/services/:id/approval", async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id);
    if (!ObjectId.isValid(id)) {
      res.status(400).json({ success: false, message: "Invalid service ID." });
      return;
    }

    const { approvalStatus } = req.body;
    const allowed = new Set(["pending", "approved", "rejected"]);
    if (!allowed.has(approvalStatus)) {
      res.status(400).json({ success: false, message: "Invalid approval status." });
      return;
    }

    const db = await getDb();
    const result = await db
      .collection("services")
      .updateOne({ _id: new ObjectId(id) }, { $set: { approvalStatus } });

    if (result.matchedCount === 0) {
      res.status(404).json({ success: false, message: "Service not found." });
      return;
    }

    res.json({ success: true, approvalStatus });
  } catch (error) {
    console.error("Update service approval error:", error);
    res.status(500).json({ success: false, message: "Failed to update service approval." });
  }
});

/**
 * PATCH /api/dashboard/services/:id/availability
 * Toggles a service's isAvailable boolean.
 */
router.patch("/services/:id/availability", async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id);
    if (!ObjectId.isValid(id)) {
      res.status(400).json({ success: false, message: "Invalid service ID." });
      return;
    }

    const { isAvailable } = req.body;
    if (typeof isAvailable !== "boolean") {
      res.status(400).json({ success: false, message: "isAvailable must be a boolean." });
      return;
    }

    const db = await getDb();
    const result = await db
      .collection("services")
      .updateOne({ _id: new ObjectId(id) }, { $set: { isAvailable } });

    if (result.matchedCount === 0) {
      res.status(404).json({ success: false, message: "Service not found." });
      return;
    }

    res.json({ success: true, isAvailable });
  } catch (error) {
    console.error("Toggle service availability error:", error);
    res.status(500).json({ success: false, message: "Failed to update availability." });
  }
});

/**
 * PATCH /api/dashboard/users/:id/role
 * Updates a user's role (customer, technician, admin).
 */
router.patch("/users/:id/role", async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id);
    if (!ObjectId.isValid(id)) {
      res.status(400).json({ success: false, message: "Invalid user ID." });
      return;
    }

    const { role } = req.body;
    const allowed = new Set(["customer", "technician", "admin"]);
    if (!allowed.has(role)) {
      res.status(400).json({ success: false, message: "Invalid role." });
      return;
    }

    const db = await getDb();
    const result = await db
      .collection("user")
      .updateOne({ _id: new ObjectId(id) }, { $set: { role } });

    if (result.matchedCount === 0) {
      res.status(404).json({ success: false, message: "User not found." });
      return;
    }

    res.json({ success: true, role });
  } catch (error) {
    console.error("Update user role error:", error);
    res.status(500).json({ success: false, message: "Failed to update user role." });
  }
});

export default router;
