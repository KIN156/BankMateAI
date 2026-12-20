
import { useState } from "react";
import "./App.css";

function App() {

  const [message, setMessage] = useState("");

  const [isLoading, setIsLoading] = useState(false); //added line

  const [messages, setMessages] = useState([
    {
      role: "assistant",
      text: "Hello! How can I help you with your banking today?"
    }
  ]);

  // function sendMessage(event) {

  //   event.preventDefault();

  //   if (message.trim() === "") return;

  //   const userMessage = {
  //     role: "user",
  //     text: message.trim()
  //   };

  //   const assistantMessage = {
  //     role: "assistant",
  //     text: "I received your message. My banking intelligence will be connected soon."
  //   };

  //   setMessages((previousMessages) => [
  //     ...previousMessages,
  //     userMessage,
  //     assistantMessage
  //   ]);

  //   setMessage("");
  // }

async function sendMessage(event) {

  event.preventDefault();

  if (!message.trim() || isLoading) return;

  const userMessage = {
    role: "user",
    text: message.trim()
  };

  setMessages((previousMessages) => [
    ...previousMessages,
    userMessage
  ]);

  setMessage("");
  setIsLoading(true);

  try {

    const response = await fetch(
      "http://localhost:5001/api/chat",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          message: userMessage.text
        })
      }
    );

    if (!response.ok) {
      throw new Error("Failed to get a response");
    }

    const data = await response.json();

    const assistantMessage = {
      role: "assistant",
      text: data.reply
    };

    setMessages((previousMessages) => [
      ...previousMessages,
      assistantMessage
    ]);

  } catch (error) {

    console.error(error);

    setMessages((previousMessages) => [
      ...previousMessages,
      {
        role: "assistant",
        text: "Sorry, I am unable to connect to the server. Please try again."
      }
    ]);

  } finally {

    setIsLoading(false);

  }
}


  return (
    <div className="app">

      <aside className="sidebar">
        <h2>BankMate AI</h2>

        <nav>
          <button>AI Assistant</button>
          <button>Spending Insights</button>
          <button>Reminders</button>
          <button>Security</button>
        </nav>
      </aside>

      <main className="main-content">

        <header className="header">
          <h3>AI Assistant</h3>
        </header>

        <section className="chat-container">

          <div className="chat-heading">
            <h1>Your Personal Banking Assistant</h1>
            <p>Ask me anything about your banking.</p>
          </div>

          <div className="chat-messages" aria-live="polite">

            {messages.map((item, index) => (
              <div
                key={index}
                className={`message ${item.role}`}
              >
                {item.text}
              </div>
            ))}
{isLoading && (
  <div className="message assistant">
    BankMate AI is thinking...
  </div>
)} 
          </div>

          <form
            className="chat-input"
            onSubmit={sendMessage}
          >

            <input
              type="text"
              placeholder="Type your message..."
              aria-label="Your banking question"
              value={message}
              onChange={(event) =>
                setMessage(event.target.value)
              }
            />

            <button
  type="submit"
  disabled={!message.trim() || isLoading}
>
  {isLoading ? "Sending..." : "Send"}
</button>
          </form>

        </section>

      </main>

    </div>
  );
}

export default App;
