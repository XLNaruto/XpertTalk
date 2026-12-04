// App logo image (served from /media/logos), sized via className.
import { toAbsoluteUrl } from "@/lib/helpers";
import { cn } from "@/lib/utils";

interface AppLogoProps {
  className?: string;
}

/** XpertTalk logo; pass className to override the default 32px size. */
export function AppLogo({ className }: AppLogoProps) {
  return (
    <img
      src={toAbsoluteUrl("media/logos/xperttalk-favilogo.png")}
      alt="XpertTalk"
      className={cn("h-8 w-8 rounded-lg", className)}
    />
  );
}
