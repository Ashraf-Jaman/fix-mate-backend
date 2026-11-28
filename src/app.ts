import path from "path";
import cors from "cors";
import express, { type Express } from "express";
import servicesRouter from "./routes/services";
import dashboardRouter from "./routes/dashboard";

const app: Express = express();

// Middleware
app.use(
  cors({
    origin: process.env.FRONTEND_URL || "http://localhost:3000",
    credentials: true,
  }),
);
app.use(express.json());
app.use("/uploads", express.static(path.resolve(process.cwd(), "uploads")));

// Routes
app.use("/api/services", servicesRouter);
app.use("/api/dashboard", dashboardRouter);

export default app;
