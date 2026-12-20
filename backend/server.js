
const express = require("express");
const cors = require("cors");
require("dotenv").config();

const app = express();
const PORT = 5001;

// Middleware
app.use(cors({
  origin: "http://localhost:5173"
}));

app.use(express.json());

// Home route
app.get("/", (req, res) => {
  res.send("BankMate AI Backend is running!");
});

// Health check API
app.get("/api/health", (req, res) => {
  res.json({
    status: "success",
    message: "BankMate AI server is healthy"
  });
});

// Chat API
app.post("/api/chat", (req, res) => {

  const { message } = req.body || {};

  if (typeof message !== "string" || !message.trim()) {
    return res.status(400).json({
      error: "A valid message is required"
    });
  }

  const reply = `You asked: "${message}". I am BankMate AI, your personal banking assistant.`;

  res.json({
    reply: reply
  });
});

// Start the server
app.listen(PORT, "127.0.0.1", () => {
  console.log(`BankMate AI server running at http://localhost:${PORT}`);
});
