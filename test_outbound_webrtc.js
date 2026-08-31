const { io } = require("socket.io-client");

async function runWebRTCTest() {
  console.log("=== STARTING BACKEND WEBRTC SIGNALING TEST ===");
  
  // Connect to the Mediasoup Call Service backend (running on port 4000)
  const socket = io("http://localhost:4000", {
    transports: ["websocket"],
    reconnection: false
  });

  socket.on("connect", async () => {
    console.log("✅ Successfully connected to WebSocket server on port 4000");

    // 1. Test Agent Login
    socket.emit("agent_login", {
      agentId: "test-agent-123",
      name: "Test Agent",
      department: "QA"
    });
    console.log("✅ Sent agent_login event");

    // 2. Test Get Router Capabilities
    console.log("⏳ Requesting Mediasoup Router Capabilities...");
    socket.emit("getRouterRtpCapabilities", {}, (res) => {
      if (res.error) {
        console.error("❌ Failed to get router capabilities:", res.error);
        socket.disconnect();
        process.exit(1);
      }
      console.log("✅ Received Router Capabilities");
      
      // 3. Test Create WebRTC Transport
      console.log("⏳ Requesting to create WebRTC Transport...");
      socket.emit("createWebRtcTransport", {}, (transportRes) => {
        if (transportRes.error) {
          console.error("❌ Failed to create WebRTC transport:", transportRes.error);
          socket.disconnect();
          process.exit(1);
        }
        
        console.log("✅ Successfully created WebRTC Transport!");
        console.log("   -> Transport ID:", transportRes.params.id);
        console.log("   -> ICE Parameters:", transportRes.params.iceParameters ? "Present" : "Missing");
        console.log("   -> DTLS Parameters:", transportRes.params.dtlsParameters ? "Present" : "Missing");

        console.log("\n🎉 ALL BACKEND WEBRTC FUNCTIONS TESTED SUCCESSFULLY!");
        
        socket.disconnect();
        process.exit(0);
      });
    });
  });

  socket.on("connect_error", (err) => {
    console.error("❌ Connection Error (is the server running on port 4000?):", err.message);
    process.exit(1);
  });
}

runWebRTCTest();
