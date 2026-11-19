
// ==========================================
// ColdChain Monitor - Login Authentication
// Backend: Render + Railway MySQL
// ==========================================

const API_BASE_URL = "https://coldchain-monitor.onrender.com";

// Login form elements
const loginForm = document.getElementById("loginForm");
const usernameInput = document.getElementById("username");
const passwordInput = document.getElementById("password");
const rememberCheckbox = document.getElementById("remember");
const loginButton = document.getElementById("loginBtn");
const message = document.getElementById("message");

// Display messages
function showMessage(text, type = "error") {
    if (!message) return;

    message.textContent = text;
    message.style.display = "block";

    message.classList.remove("error", "success");
    message.classList.add(type);
}

// Hide messages
function hideMessage() {
    if (!message) return;

    message.textContent = "";
    message.style.display = "none";
}

// Password visibility toggle
const togglePassword = document.getElementById("togglePassword");

if (togglePassword && passwordInput) {
    togglePassword.addEventListener("click", () => {
        const isPassword = passwordInput.type === "password";

        passwordInput.type = isPassword ? "text" : "password";
        togglePassword.textContent = isPassword ? "Hide" : "Show";
    });
}

// Restore remembered email
document.addEventListener("DOMContentLoaded", () => {
    const savedEmail = localStorage.getItem("rememberedEmail");

    if (savedEmail && usernameInput) {
        usernameInput.value = savedEmail;

        if (rememberCheckbox) {
            rememberCheckbox.checked = true;
        }
    }
});

// Login form submission
if (loginForm) {
    loginForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        hideMessage();

        const email = usernameInput?.value.trim().toLowerCase();
        const password = passwordInput?.value;

        if (!email || !password) {
            showMessage("Please enter your email and password.");
            return;
        }

        const originalButtonText = loginButton?.textContent || "Login";

        if (loginButton) {
            loginButton.disabled = true;
            loginButton.textContent = "Signing in...";
        }

        try {
            const response = await fetch(
                `${API_BASE_URL}/api/auth/login`,
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        email: email,
                        password: password
                    })
                }
            );

            const data = await response.json().catch(() => ({}));

            if (!response.ok) {
                throw new Error(
                    data.error || "Invalid email or password."
                );
            }

            if (!data.token) {
                throw new Error(
                    "Authentication token was not received from the server."
                );
            }

            // Store authentication details
            localStorage.setItem("isLoggedIn", "true");
            localStorage.setItem("authToken", data.token);
            localStorage.setItem(
                "loggedInUser",
                data.user?.name || email
            );

            // Remember email if selected
            if (rememberCheckbox?.checked) {
                localStorage.setItem("rememberedEmail", email);
            } else {
                localStorage.removeItem("rememberedEmail");
            }

            showMessage("Login successful! Redirecting...", "success");

            // Redirect to dashboard
            setTimeout(() => {
                window.location.href = "../dashboard/dashboard.html";
            }, 700);

        } catch (error) {
            console.error("Login error:", error);

            if (error instanceof TypeError) {
                showMessage(
                    "Unable to connect to the server. Please check your connection."
                );
            } else {
                showMessage(
                    error.message || "Login failed. Please try again."
                );
            }

        } finally {
            if (loginButton) {
                loginButton.disabled = false;
                loginButton.textContent = originalButtonText;
            }
        }
    });
}
