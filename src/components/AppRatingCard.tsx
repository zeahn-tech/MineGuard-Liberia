import { Star } from "lucide-react";
import { api } from "@/lib/backend";
import { useMutation, useQuery } from "@/lib/backend-react";
import { findMyRating } from "@/lib/ratings";
import { PageLoading } from "@/components/PageLoading";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { RatingPrompt } from "@/components/RatingPrompt";

/** "Rate MineGuard Liberia" — for every signed-in account (public, company or Ministry). One rating per
 *  account, changeable. It rates the platform, not any company or person. */
export function AppRatingCard() {
  const mine = useQuery(api.account.myRatings);
  const submit = useMutation(api.account.submitRating);
  const existing = findMyRating(mine, "app");
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Star className="size-4" /> Rate this platform
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        <p className="text-muted-foreground">
          Tell the Ministry how well MineGuard Liberia works for you. It takes a few seconds and is optional.
        </p>
        {mine === undefined ? (
          <PageLoading shape="form" label="your rating" rows={1} compact />
        ) : (
          <RatingPrompt
            key={existing ? `r${existing.updatedAt}` : "new"}
            title="How would you rate MineGuard Liberia?"
            existing={existing}
            onSubmit={(score, comment) => submit({ kind: "app", score, comment })}
          />
        )}
      </CardContent>
    </Card>
  );
}
