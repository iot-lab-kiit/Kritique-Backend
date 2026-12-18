import dotenv from "dotenv";
import type { Request, Response } from "express";
import { createResponse } from "../../response";
import type { NewRequest } from "../@types/express";
import type { UserQuery } from "../@types/user";
import {
  CREATED,
  DELETED,
  EMAIL_NOT_ALLOWED,
  INTERNAL_SERVER_ERROR,
  SUCCESSFUL,
  TOKEN_REQUIRED,
  UNAUTHORIZED,
  USER_NOT_FOUND,
} from "../constants/statusCode";
import { firebaseAuth } from "../lib/firebase-admin";
import { randomName } from "../lib/random-names";
import FacultyModel from "../model/faculty";
import FacultyReactionModel from "../model/facultyReaction";
import ReviewModel from "../model/review";
import ReviewVoteModel from "../model/reviewVote";
import UserModel from "../model/user";

dotenv.config();

export const authorizeUser = async (req: Request, res: Response) => {
  try {
    const { token, role }: UserQuery = req.body;
    if (!token) return res.send(createResponse(TOKEN_REQUIRED, null));
    if (role === "admin")
      return res.status(403).send(createResponse(UNAUTHORIZED, null));
    const user = await firebaseAuth.verifyIdToken(token.split(" ")[1]);
    const record = await firebaseAuth.getUser(user.uid);
    const email = record.email;

    if (
      !email?.endsWith("@kiit.ac.in") &&
      process.env.ALLOW_KIIT_ONLY === "true"
    )
      return res.send(createResponse(EMAIL_NOT_ALLOWED, null));
    const userRecord = await UserModel.findOne({ uid: user.uid });
    // const userRecord = await UserModel.findOne(
    //   { uid: user.uid },
    //   { name: user.name },
    //   { new: true }
    // );
    if (userRecord) return res.send(createResponse(SUCCESSFUL, userRecord));

    const newUser = new UserModel({
      uid: user.uid,
      email,
      photoUrl: user.picture,
      role: "user",
      name: user.name,
      anon_name: randomName(),
      waitList: [],
    });
    await newUser.save();
    return res.send(createResponse(CREATED, newUser));
  } catch (error: any) {
    console.log(error);
    return res.send(createResponse(INTERNAL_SERVER_ERROR, null));
  }
};

export const deleteUser = async (req: NewRequest, res: Response) => {
  try {
    const uid = req.user?.uid;
    if (!uid) return res.status(401).send(createResponse(TOKEN_REQUIRED, null));
    if (req.params.id !== uid)
      return res.status(403).send(createResponse(UNAUTHORIZED, null));
    const userRecord = await UserModel.findOneAndDelete({ uid: uid });

    if (!userRecord) return res.send(createResponse(USER_NOT_FOUND, null));

    await FacultyReactionModel.deleteMany({ user: userRecord._id });
    await ReviewVoteModel.deleteMany({ user: userRecord._id });

    const userHistory = await ReviewModel.find({ createdBy: userRecord._id });
    if (userHistory.length > 0) {
      for (let i = 0; i < userHistory.length; i++) {
        const faculty = await FacultyModel.findById(
          userHistory[i].createdFor.toString(),
        );
        if (!faculty) continue;

        faculty.reviewList = faculty.reviewList.filter(
          (r) => r.toString() !== userHistory[i].createdFor.toString(),
        );
        const totalRatings = faculty.totalRatings;
        const avgRating = faculty.avgRating;

        if (totalRatings == 1) {
          faculty.avgRating = 0;
          faculty.totalRatings = 0;
        } else {
          const newAvg =
            (totalRatings * avgRating - userHistory[i].rating) /
            (totalRatings - 1);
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
          { returnDocument: "after" },
        );

        await ReviewVoteModel.deleteMany({ review: userHistory[i]._id });
        await ReviewModel.findByIdAndDelete(userHistory[i]._id);
      }
    }

    await firebaseAuth.deleteUser(uid);
    return res.send(createResponse(DELETED, {}));
  } catch (error: any) {
    console.log(error);
    return res.send(createResponse(INTERNAL_SERVER_ERROR, null));
  }
};
