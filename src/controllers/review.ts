import type { Request, Response } from "express";
import type { SortOrder } from "mongoose";
import { createResponse } from "../../response";
// import { isProfane } from "../lib/profanity";
import type { NewRequest } from "../@types/express";
import type { review, reviewQuery } from "../@types/review";
import {
  ALREADY_REVIEWED,
  ALREADY_VOTED,
  CREATED,
  DELETED,
  FACULTY_NOT_FOUND,
  INTERNAL_SERVER_ERROR,
  INVALID_REQUEST,
  PROFANITY_DETECTED,
  REVIEW_NOT_FOUND,
  SUCCESSFUL,
  TOKEN_REQUIRED,
  UNAUTHORIZED,
  UPDATED,
  USER_NOT_FOUND,
  VOTE_NOT_FOUND,
  VOTE_REMOVED,
} from "../constants/statusCode";
import FacultyModel from "../model/faculty";
import ReviewModel from "../model/review";
import ReviewVoteModel from "../model/reviewVote";
import UserModel from "../model/user";

async function recomputeCategoryAverages(facultyId: string) {
  const reviews = await ReviewModel.find({ createdFor: facultyId });

  let teachingSum = 0,
    teachingCount = 0;
  let behaviourSum = 0,
    behaviourCount = 0;
  let marksSum = 0,
    marksCount = 0;

  for (const r of reviews) {
    if (r.teachingRating != null) {
      teachingSum += r.teachingRating;
      teachingCount++;
    }
    if (r.behaviourRating != null) {
      behaviourSum += r.behaviourRating;
      behaviourCount++;
    }
    if (r.marksRating != null) {
      marksSum += r.marksRating;
      marksCount++;
    }
  }

  await FacultyModel.findByIdAndUpdate(facultyId, {
    avgTeaching: teachingCount > 0 ? teachingSum / teachingCount : 0,
    avgBehaviour: behaviourCount > 0 ? behaviourSum / behaviourCount : 0,
    avgMarks: marksCount > 0 ? marksSum / marksCount : 0,
  });
}

export const getUserHistory = async (req: NewRequest, res: Response) => {
  try {
    const { limit, page } = req.query as unknown as reviewQuery;
    const uid = req.user?.uid;
    if (!uid) return res.status(401).send(createResponse(TOKEN_REQUIRED, null));
    if (req.params.id !== uid)
      return res.status(403).send(createResponse(UNAUTHORIZED, null));
    const user = await UserModel.findOne({ uid }).select("_id");
    if (!user) return res.send(createResponse(USER_NOT_FOUND, null));

    const reviews = await ReviewModel.find({ createdBy: user?._id })
      .sort({ updatedAt: -1 })
      .populate({
        path: "createdFor",
        select:
          "-createdAt -updatedAt -__v -reviewList -avgRating -totalRatings",
      })
      .limit(limit ? limit : 10)
      .skip(page ? page * (limit ? limit : 10) : 0)
      .select("-updatedAt -__v -status -createdBy");
    if (reviews.length === 0 && page == 0)
      return res.send(createResponse(REVIEW_NOT_FOUND, null));

    return res.send(createResponse(SUCCESSFUL, reviews));
  } catch (error: any) {
    console.log(error);
    return res.send(createResponse(INTERNAL_SERVER_ERROR, null));
  }
};

export const getAllReview = async (req: Request, res: Response) => {
  try {
    const { limit, page, createdBy } = req.query as unknown as reviewQuery;
    const reviews = await ReviewModel.find({
      createdBy: createdBy ? createdBy : { $exists: true },
    })
      .limit(limit ? limit : 10)
      .skip(page ? page * (limit ? limit : 10) : 0)
      .select("-createdFor")
      .populate({
        path: "createdBy",
        select: "-createdAt -updatedAt -__v -role -status",
      })
      .sort({ createdAt: -1 })
      .select("-updatedAt -__v -status");
    if (reviews.length === 0 && page == 0)
      return res.send(createResponse(REVIEW_NOT_FOUND, null));

    res.send(createResponse(SUCCESSFUL, reviews));
  } catch (error: any) {
    console.log(error);
    return res.send(createResponse(INTERNAL_SERVER_ERROR, null));
  }
};

export const createReview = async (req: NewRequest, res: Response) => {
  try {
    const {
      createdFor,
      rating,
      teachingRating,
      behaviourRating,
      marksRating,
      feedback,
    }: review = req.body;
    if (!createdFor || !rating || !feedback)
      return res.send(createResponse(INVALID_REQUEST, null));
    // if (isProfane(feedback))
    //   return res.send(createResponse(PROFANITY_DETECTED, null));

    if (!req.user) return res.send(createResponse(USER_NOT_FOUND, null));
    const user = await UserModel.findOne({ uid: req.user.uid });
    if (!user) return res.send(createResponse(USER_NOT_FOUND, null));

    const faculty = await FacultyModel.findById(createdFor);
    if (!faculty) return res.send(createResponse(FACULTY_NOT_FOUND, null));

    for (const reviewId of faculty.reviewList) {
      const review = await ReviewModel.findById(reviewId);
      if (review && review.createdBy.equals(user._id))
        return res.send(createResponse(ALREADY_REVIEWED, null));
    }

    const newReview = new ReviewModel({
      createdBy: user._id,
      createdFor,
      rating,
      teachingRating: teachingRating ?? null,
      behaviourRating: behaviourRating ?? null,
      marksRating: marksRating ?? null,
      feedback,
    });
    await newReview.save();

    const newrating = newReview.rating;
    const total = faculty.totalRatings;
    const avgRating = faculty.avgRating;
    const newavg = (avgRating * total + newrating) / (total + 1);

    faculty.avgRating = newavg;
    faculty.reviewList.push(newReview._id);
    faculty.totalRatings = total + 1;

    const updatedFaculty = await FacultyModel.findByIdAndUpdate(
      createdFor,
      {
        avgRating: faculty.avgRating,
        totalRatings: faculty.totalRatings,
        reviewList: faculty.reviewList,
      },
      { returnOriginal: false },
    );
    if (!updatedFaculty)
      return res.send(createResponse(FACULTY_NOT_FOUND, null));

    await recomputeCategoryAverages(createdFor);

    res.send(createResponse(CREATED, newReview));
  } catch (error: any) {
    console.log(error);
    return res.send(createResponse(INTERNAL_SERVER_ERROR, null));
  }
};

export const getFacultyReviewById = async (req: Request, res: Response) => {
  try {
    const { limit, page, sort } = req.query as unknown as reviewQuery;
    const facultyId = req.params.facultyId;

    if (!facultyId) return res.send(createResponse(INVALID_REQUEST, null));

    const faculty = await FacultyModel.findById(facultyId);
    if (!faculty) return res.send(createResponse(FACULTY_NOT_FOUND, null));

    const totalCount = await ReviewModel.countDocuments({
      createdFor: facultyId,
    });
    faculty.totalRatings = totalCount;

    const sortOption: Record<string, SortOrder> =
      sort === "top" ? { upvotes: -1, createdAt: -1 } : { createdAt: -1 };

    const reviews = await ReviewModel.find({ createdFor: facultyId })
      .limit(limit ? limit : 10)
      .skip(page ? page * (limit ? limit : 10) : 0)
      .sort(sortOption);

    if (reviews.length === 0 && page == 0)
      return res.send(createResponse(REVIEW_NOT_FOUND, null));

    if (reviews) {
      faculty.reviewList = reviews.map((r) => r._id);
      await faculty.populate({
        path: "reviewList",
        populate: {
          path: "createdBy",
          select: "-role -updatedAt -createdAt -__v -status",
        },
        select: "-createdFor -updatedAt -__v -status",
      });
    }
    if (faculty.reviewList.length === 0 && page == 0)
      return res.send(createResponse(REVIEW_NOT_FOUND, null));

    res.send(createResponse(SUCCESSFUL, faculty.reviewList));
  } catch (error: any) {
    console.log(error);
    return res.send(createResponse(INTERNAL_SERVER_ERROR, null));
  }
};

export const updateReview = async (req: NewRequest, res: Response) => {
  try {
    const id = req.params.reviewId;
    const {
      rating,
      teachingRating,
      behaviourRating,
      marksRating,
      feedback,
    }: review = req.body;
    if (
      !id ||
      (!rating &&
        !feedback &&
        teachingRating == null &&
        behaviourRating == null &&
        marksRating == null)
    )
      return res.send(createResponse(INVALID_REQUEST, null));

    const review = await ReviewModel.findById(id);
    if (!review) return res.send(createResponse(REVIEW_NOT_FOUND, null));
    if (!req.user)
      return res.status(401).send(createResponse(TOKEN_REQUIRED, null));
    const owner = await UserModel.findOne({ uid: req.user.uid }).select("_id");
    if (!owner || !review.createdBy.equals(owner._id)) {
      return res.status(403).send(createResponse(UNAUTHORIZED, null));
    }

    const oldRating = review.rating;
    if (rating) {
      if (rating >= 1.0 && rating <= 5.0) review.rating = rating;
      else return res.send(createResponse(INVALID_REQUEST, null));
    }

    if (teachingRating != null) {
      if (teachingRating >= 1.0 && teachingRating <= 5.0)
        review.teachingRating = teachingRating;
      else return res.send(createResponse(INVALID_REQUEST, null));
    }
    if (behaviourRating != null) {
      if (behaviourRating >= 1.0 && behaviourRating <= 5.0)
        review.behaviourRating = behaviourRating;
      else return res.send(createResponse(INVALID_REQUEST, null));
    }
    if (marksRating != null) {
      if (marksRating >= 1.0 && marksRating <= 5.0)
        review.marksRating = marksRating;
      else return res.send(createResponse(INVALID_REQUEST, null));
    }

    if (feedback) review.feedback = feedback;
    const newReview = await ReviewModel.findByIdAndUpdate(
      id,
      {
        rating: review.rating,
        teachingRating: review.teachingRating,
        behaviourRating: review.behaviourRating,
        marksRating: review.marksRating,
        feedback: review.feedback,
      },
      { timestamps: true, runValidators: true },
    );

    const facId = review.createdFor.toString();
    const faculty = await FacultyModel.findById(facId);
    if (!faculty) return res.send(createResponse(FACULTY_NOT_FOUND, null));

    if (rating) {
      const total = faculty.totalRatings;
      const avg = faculty.avgRating;
      const newavg = (avg * total - oldRating + rating) / total;
      faculty.avgRating = newavg;
    }

    const updatedFaculty = await FacultyModel.findByIdAndUpdate(
      facId,
      {
        avgRating: faculty.avgRating,
        totalRatings: faculty.totalRatings,
        reviewList: faculty.reviewList,
      },
      { new: true },
    );

    await recomputeCategoryAverages(facId);

    res.send(createResponse(UPDATED, newReview));
  } catch (error: any) {
    console.log(error);
    return res.send(createResponse(INTERNAL_SERVER_ERROR, null));
  }
};

export const deleteReview = async (req: NewRequest, res: Response) => {
  try {
    const { id } = req.params;
    if (!id) return res.send(createResponse(INVALID_REQUEST, null));

    const review = await ReviewModel.findById(id);
    if (!review) return res.send(createResponse(REVIEW_NOT_FOUND, null));
    if (!req.user)
      return res.status(401).send(createResponse(TOKEN_REQUIRED, null));
    const owner = await UserModel.findOne({ uid: req.user.uid }).select("_id");
    if (!owner || !review.createdBy.equals(owner._id)) {
      return res.status(403).send(createResponse(UNAUTHORIZED, null));
    }

    // Get the faculty for which the review is being created and remove it from the list. And Update the faculty
    const faculty = await FacultyModel.findById(review.createdFor.toString());
    if (!faculty) return res.send(createResponse(FACULTY_NOT_FOUND, null));

    faculty.reviewList = faculty.reviewList.filter((r) => r.toString() !== id);

    const totalRatings = faculty.totalRatings;
    const avgRating = faculty.avgRating;

    if (totalRatings == 1) {
      faculty.avgRating = 0;
      faculty.totalRatings = 0;
    } else {
      const newAvg =
        (totalRatings * avgRating - review.rating) / (totalRatings - 1);
      faculty.avgRating = newAvg;
      faculty.totalRatings = totalRatings - 1;
    }

    await FacultyModel.findByIdAndUpdate(
      faculty._id,
      {
        avgRating: faculty.avgRating,
        totalRatings: faculty.totalRatings,
        reviewList: faculty.reviewList,
      },
      { returnOriginal: false },
    );
    await ReviewVoteModel.deleteMany({ review: id });
    await ReviewModel.findByIdAndDelete(id);

    await recomputeCategoryAverages(review.createdFor.toString());

    res.send(createResponse(DELETED, {}));
  } catch (error: any) {
    console.log(error);
    return res.send(createResponse(INTERNAL_SERVER_ERROR, null));
  }
};

export const renderGetAllReviews = async (req: Request, res: Response) => {
  try {
    const reviews = await ReviewModel.find();
    if (!reviews) res.json({ message: "Review not found" });
    res.render("review/reviewList", { reviews });
  } catch (e: any) {
    console.log(e);
    res.json({ message: e.message });
  }
};

export const renderCreateReview = async (req: Request, res: Response) => {
  try {
    res.render("review/createReview");
  } catch (e: any) {
    console.error(e);
    res.json({ message: e.message });
  }
};

export const renderUpdateReview = async (req: Request, res: Response) => {
  try {
    const reviewId = req.params.id;
    if (!reviewId) res.json({ message: "Please provide a valid id" });

    const review = await ReviewModel.findById(reviewId);
    if (!review) res.json({ message: "Review not found" });

    res.render("review/updateReview", { review });
  } catch (e: any) {
    console.log(e);
    res.json({ message: e.message });
  }
};

export const renderFacultyReviews = async (req: Request, res: Response) => {
  try {
    const id = req.params.id;
    const reviews = await ReviewModel.find({ createdFor: id });
    if (!reviews) res.json({ message: "Review not found" });

    res.render("review/reviewList", { reviews });
  } catch (e: any) {
    console.log(e);
    res.json({ message: e.message });
  }
};
