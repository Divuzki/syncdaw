import "@fontsource-variable/familjen-grotesk";
import "@fontsource-variable/instrument-sans";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import { Navigate, Outlet, RouterProvider, createBrowserRouter, useLocation, useRouteError } from "react-router-dom";
import { Toaster } from "sonner";
import { queries } from "./api";
import { Landing } from "./pages/Landing";
import { Sessions } from "./pages/Sessions";
import { DesktopLogin, Join, SignIn } from "./pages/SignIn";
import { Shell } from "./ui/Shell";
import { useMe } from "./ui/hooks";
import { Button, Loading, Problem } from "./ui/kit";
import "./styles.css";

const NewSession = lazy(() => import("./pages/NewSession"));
const Session = lazy(() => import("./pages/Session"));
const Plans = lazy(() => import("./pages/Plans"));
const Settings = lazy(() => import("./pages/Settings"));
const Admin = lazy(() => import("./pages/Admin"));
const Agent = lazy(() => import("./pages/Agent"));

function Home() {
  const me = useMe();
  if (me.isPending) return <Loading />;
  if (me.error) return <Problem error={me.error} retry={() => void me.refetch()} />;
  return me.data ? (
    <Shell>
      <Sessions />
    </Shell>
  ) : (
    <Landing />
  );
}

/** Pages that need a login. Signing in brings the person back to where they were headed. */
function Private() {
  const me = useMe();
  const { pathname, search } = useLocation();
  if (me.isPending) return <Loading />;
  if (me.error) return <Problem error={me.error} retry={() => void me.refetch()} />;
  if (!me.data) return <Navigate to={`/signin?next=${encodeURIComponent(pathname + search)}`} replace />;
  return (
    <Suspense fallback={<Loading />}>
      <Outlet />
    </Suspense>
  );
}
const Framed = () => (
  <Shell>
    <Suspense fallback={<Loading />}>
      <Outlet />
    </Suspense>
  </Shell>
);

function Crash() {
  const err = useRouteError() as Error & { status?: number };
  const missing = err.status === 404;
  return (
    <div className="empty tall">
      <h1>{missing ? "There's nothing here" : "This page stopped working"}</h1>
      <p>{missing ? "The link may be old or mistyped." : "Your files are safe. Reload to carry on."}</p>
      {missing ? <Button look="primary" onClick={() => location.assign("/")}>Go to your sessions</Button> : <Button look="primary" onClick={() => location.reload()}>Reload</Button>}
    </div>
  );
}

const router = createBrowserRouter([
  {
    errorElement: <Crash />,
    children: [
      { path: "/", element: <Home /> },
      { path: "/signin", element: <SignIn /> },
      { path: "/join/:token", element: <Join /> },
      { path: "/agent", element: <Suspense fallback={null}><Agent /></Suspense> },
      {
        element: <Private />,
        children: [
          { path: "/s/:id", element: <Session /> },
          { path: "/desktop-login", element: <DesktopLogin /> },
          { element: <Framed />, children: [{ path: "/new", element: <NewSession /> }, { path: "/plans", element: <Plans /> }, { path: "/settings", element: <Settings /> }, { path: "/admin", element: <Admin /> }] },
        ],
      },
    ],
  },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queries}>
      <RouterProvider router={router} />
      <Toaster position="bottom-center" toastOptions={{ className: "toast" }} />
    </QueryClientProvider>
  </StrictMode>,
);
