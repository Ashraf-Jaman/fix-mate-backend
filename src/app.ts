import path from "path";
import cors from "cors";
import express, { type Express } from "express";
import servicesRouter from "./routes/services";
import dashboardRouter from "./routes/dashboard";
import paymentsRouter from "./routes/payments";

const app: Express = express();

// Middleware
app.use(
  cors({
    origin: process.env.FRONTEND_URL || "http://localhost:3000",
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

// Routes
app.use("/api/services", servicesRouter);
app.use("/api/dashboard", dashboardRouter);
app.use("/api/payments", paymentsRouter);

export default app;
