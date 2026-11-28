import fs from "fs";
import path from "path";
import { Router, type Request, type Response } from "express";
import { ObjectId } from "mongodb";
import multer from "multer";
import { getDb } from "../db";

const router = Router();

const uploadsDir = path.resolve(process.cwd(), "uploads");
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, uploadsDir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const safeName = `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
    cb(null, safeName);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith("image/")) {
      cb(null, true);
    } else {
      cb(new Error("Only image files are allowed"));
    }
  },
});

const VALID_SERVICE_MODES = new Set(["in-home", "drop-off", "remote"]);


router.post("/", upload.single("image"), async (req: Request, res: Response) => {
  try {
    const {
      title,
      category,
      description,
      basePrice,
      estimatedDuration,
      serviceMode,
      serviceArea,
      technicianName,
      technicianEmail,
    } = req.body;

    if (
      !title?.trim() ||
      !category?.trim() ||
      !description?.trim() ||
      basePrice === undefined ||
      !estimatedDuration?.trim() ||
      !serviceMode?.trim() ||
      !serviceArea?.trim() ||
      !technicianName?.trim() ||
      !technicianEmail?.trim()
    ) {
      res.status(400).json({
        success: false,
        message: "All required service fields must be provided.",
      });
      return;
    }

    const parsedPrice = Number(basePrice);
    if (Number.isNaN(parsedPrice) || parsedPrice < 0) {
      res.status(400).json({
        success: false,
        message: "Base price must be a valid non-negative number.",
      });
      return;
    }

    if (!VALID_SERVICE_MODES.has(serviceMode.trim())) {
      res.status(400).json({
        success: false,
        message: "Invalid service mode.",
      });
      return;
    }

    const db = await getDb();

    // Only technicians can add a service
    const user = await db
      .collection("user")
      .findOne({ email: technicianEmail.trim() });
    if (!user || user.role !== "technician") {
      res.status(403).json({
        success: false,
        message: "Only registered technicians can upload services.",
      });
      return;
    }

    const imageUrl = req.file
      ? `${req.protocol}://${req.get("host")}/uploads/${req.file.filename}`
      : "";

    const serviceDoc = {
      title: title.trim(),
      category: category.trim(),
      description: description.trim(),
      image: imageUrl,
      basePrice: parsedPrice,
      estimatedDuration: estimatedDuration.trim(),
      serviceMode: serviceMode.trim(),
      serviceArea: serviceArea.trim(),
      technicianName: technicianName.trim(),
      technicianEmail: technicianEmail.trim(),
      approvalStatus: "pending",
      isAvailable: true,
      createdAt: new Date(),
    };

    const result = await db.collection("services").insertOne(serviceDoc);

    res.status(201).json({
      success: true,
      message: "Service submitted successfully.",
      service: {
        _id: result.insertedId,
        ...serviceDoc,
      },
    });
  } catch (error) {
    console.error("Error creating service:", error);
    res.status(500).json({
      success: false,
      message: "Failed to save service. Please try again.",
    });
  }
});


router.get("/", async (_req: Request, res: Response) => {
  try {
    const db = await getDb();
    const services = await db
      .collection("services")
      .find({ approvalStatus: "approved", isAvailable: { $ne: false } })
      .sort({ createdAt: -1 })
      .toArray();

    res.json({ success: true, services });
  } catch (error) {
    console.error("Error fetching services:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch services.",
    });
  }
});

/**
 * GET /api/services/:id
 * Fetches a single service by MongoDB ObjectId.
 */
router.get("/:id", async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id);
    if (!ObjectId.isValid(id)) {
      res.status(400).json({ success: false, message: "Invalid service ID." });
      return;
    }

    const db = await getDb();
    const service = await db
      .collection("services")
      .findOne({ _id: new ObjectId(id) });

    if (!service) {
      res.status(404).json({ success: false, message: "Service not found." });
      return;
    }

    res.json({ success: true, service });
  } catch (error) {
    console.error("Error fetching service:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch service.",
    });
  }
});

/**
 * POST /api/services/:id/requests
 * Creates a repair/booking request for a specific service.
 */
router.post("/:id/requests", async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id);
    if (!ObjectId.isValid(id)) {
      res.status(400).json({ success: false, message: "Invalid service ID." });
      return;
    }

    const { phone, address, preferredDate, problemDescription, customerEmail } =
      req.body;

    if (!phone?.trim() || !address?.trim() || !problemDescription?.trim()) {
      res.status(400).json({
        success: false,
        message: "Phone number, address, and problem description are required.",
      });
      return;
    }

    if (!customerEmail?.trim()) {
      res.status(401).json({
        success: false,
        message: "Please sign in as a customer to book a service.",
      });
      return;
    }

    const db = await getDb();

    // Only customers can book services
    const customer = await db
      .collection("user")
      .findOne({ email: customerEmail.trim() });
    const customerRole = customer?.role || "customer";
    if (!customer || customerRole !== "customer") {
      res.status(403).json({
        success: false,
        message: "Only customers can book services.",
      });
      return;
    }

    const service = await db
      .collection("services")
      .findOne({ _id: new ObjectId(id) });

    if (!service) {
      res.status(404).json({ success: false, message: "Service not found." });
      return;
    }

    if (service.approvalStatus !== "approved" || service.isAvailable === false) {
      res.status(403).json({
        success: false,
        message: "This service is not currently published for booking.",
      });
      return;
    }

    // One customer can book a service once at a time (until completed & paid, or rejected)
    const existingActive = await db.collection("serviceRequests").findOne({
      serviceId: new ObjectId(id),
      customerEmail: customerEmail.trim(),
      $or: [
        { status: { $in: ["pending", "accepted"] } },
        { status: "completed", paymentStatus: { $ne: "paid" } },
      ],
    });

    if (existingActive) {
      res.status(409).json({
        success: false,
        message:
          "You already have an active or unpaid booking for this service.",
      });
      return;
    }

    const requestDoc = {
      serviceId: new ObjectId(id),
      serviceTitle: service.title,
      basePrice: Number(service.basePrice) || 0,
      technicianEmail: service.technicianEmail,
      customerEmail: customerEmail.trim(),
      phone: phone.trim(),
      address: address.trim(),
      preferredDate: preferredDate?.trim() || "",
      problemDescription: problemDescription.trim(),
      status: "pending",
      paymentStatus: "unpaid",
      paymentMethod: null,
      createdAt: new Date(),
    };

    const result = await db.collection("serviceRequests").insertOne(requestDoc);

    res.status(201).json({
      success: true,
      message: "Repair request submitted successfully.",
      request: {
        _id: result.insertedId,
        ...requestDoc,
      },
    });
  } catch (error) {
    console.error("Error submitting repair request:", error);
    res.status(500).json({
      success: false,
      message: "Failed to submit repair request.",
    });
  }
});

export default router;
