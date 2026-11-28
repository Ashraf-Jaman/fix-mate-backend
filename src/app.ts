import path from "path";
import cors from "cors";
import express, { type Express, type Request, type Response } from "express";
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

// Test route
app.get("/", (_req: Request, res: Response) => {
  res.send("Express server is running!");
});

// API routes
app.get("/api", (_req: Request, res: Response) => {
  res.json({
    success: true,
    message: "Welcome to my TypeScript backend!",
  });
});

app.use("/api/services", servicesRouter);
app.use("/api/dashboard", dashboardRouter);

export default app;
