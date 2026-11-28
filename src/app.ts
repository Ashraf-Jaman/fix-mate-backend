import path from "path";
import cors from "cors";
import express, { type Express } from "express";
import servicesRouter from "./routes/services";
import dashboardRouter from "./routes/dashboard";
import paymentsRouter from "./routes/payments";

const app: Express = express();

// Trust reverse proxy headers (Render, Railway, Vercel, Nginx) for req.protocol
app.set("trust proxy", 1);

const allowedOrigins = (process.env.FRONTEND_URL || "http://localhost:3000")
  .split(",")
  .map((o) => o.trim().replace(/\/+$/, ""))
  .filter(Boolean);

// Middleware
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin.replace(/\/+$/, ""))) {
        callback(null, true);
      } else {
        callback(new Error("Not allowed by CORS"));
      }
    },
    credentials: true,
  }),
);

// Stripe webhook needs the raw body for signature verification
app.use(
  "/api/payments/webhook",
  express.raw({ type: "application/json" }),
);

// Parse JSON for all other routes
app.use(express.json());
app.use("/uploads", express.static(path.resolve(process.cwd(), "uploads")));

// Health check
app.get("/", (_req, res) => {
  res.json({ status: "ok", service: "fix-mate-backend" });
});
app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
});

// Routes
app.use("/api/services", servicesRouter);
app.use("/api/dashboard", dashboardRouter);
app.use("/api/payments", paymentsRouter);

export default app;
